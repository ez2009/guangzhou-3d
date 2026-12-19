// 城市漫游控制器：第一 / 第三人称、建筑碰撞、地形贴合、地标交互与轻量 HUD。
import * as THREE from 'three';
import { BLD, FILL } from '../world/schema.js';

const CELL = 48;
const PLAYER_RADIUS = 0.58;
const WALK = 4.8;
const RUN = 8.2;

export class WalkMode {
  constructor(camera, rig, dom, getWorld, scene) {
    this.camera = camera;
    this.rig = rig;
    this.dom = dom;
    this.getWorld = getWorld;
    this.scene = scene;
    this.active = false;
    this.thirdPerson = false;
    this.keys = new Set();
    this.player = new THREE.Vector3();
    this.velocity = 0;
    this.yaw = 0;
    this.pitch = 0;
    this.eyeHeight = 1.72;
    this.sensitivity = 0.0021;
    this.cells = new Map();
    this.source = null;
    this.fillSource = null;
    this.nearLandmark = null;
    this.destination = null;
    this.lastLandmarkScan = 0;
    this.saveAccumulator = 0;
    this.saveKey = 'canton-city-walk-save-v1';
    this._forward = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._move = new THREE.Vector3();
    this._camTarget = new THREE.Vector3();
    this._camDesired = new THREE.Vector3();
    this._euler = new THREE.Euler(0, 0, 0, 'YXZ');
    this._lastPos = new THREE.Vector3();

    this.avatar = new THREE.Group();
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0x263746, roughness: 0.78 });
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xd9ad8c, roughness: 0.82 });
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.34, 0.62, 4, 8), bodyMat);
    body.position.y = 1.02;
    body.castShadow = true;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 10), skinMat);
    head.position.y = 1.62;
    head.castShadow = true;
    this.avatar.add(body, head);
    this.avatar.visible = false;
    this.scene?.add(this.avatar);

    this.hud = document.createElement('div');
    this.hud.id = 'walk-hud';
    this.hud.innerHTML = '<div class="walk-hud-top"><b>城市漫游</b><span class="walk-mode-tag">第一人称</span></div><div class="walk-hud-stats"><span>速度 <b data-speed>0.0</b> m/s</span><span>坐标 <b data-coord>—</b></span></div><div class="walk-nearby" data-nearby>探索广州街区</div><div class="walk-destination" data-destination>点击左下角地图设置目的地</div><div class="walk-hud-help">WASD 移动 · Shift 奔跑 · V 切换视角 · E 互动 · 地图点选目的地 · M 取消 · T 时间 · Y 天气 · F 退出</div>';
    document.body.appendChild(this.hud);
    this.speedEl = this.hud.querySelector('[data-speed]');
    this.coordEl = this.hud.querySelector('[data-coord]');
    this.nearEl = this.hud.querySelector('[data-nearby]');
    this.destinationEl = this.hud.querySelector('[data-destination]');
    this.modeEl = this.hud.querySelector('.walk-mode-tag');

    this._onKeyDown = (e) => {
      if (!this.active || e.repeat) return;
      if (['KeyW','KeyA','KeyS','KeyD','ShiftLeft','ShiftRight'].includes(e.code)) {
        this.keys.add(e.code); e.preventDefault();
      } else if (e.code === 'KeyV') {
        this.thirdPerson = !this.thirdPerson;
        this.avatar.visible = this.thirdPerson;
        this.modeEl.textContent = this.thirdPerson ? '第三人称' : '第一人称';
        this.toast(this.thirdPerson ? '已切换第三人称视角' : '已切换第一人称视角');
      } else if (e.code === 'KeyE') {
        this.interact();
      } else if (e.code === 'KeyM') {
        this.destination = null;
        this.destinationEl.textContent = '点击左下角地图设置目的地';
      }
    };
    this._onKeyUp = (e) => this.keys.delete(e.code);
    this._onMouseMove = (e) => {
      if (!this.active || document.pointerLockElement !== this.dom) return;
      this.yaw -= e.movementX * this.sensitivity;
      this.pitch = THREE.MathUtils.clamp(this.pitch - e.movementY * this.sensitivity, -1.15, 1.15);
      if (!this.thirdPerson) this.applyRotation();
    };
    this._onPointerLock = () => { if (this.active && document.pointerLockElement !== this.dom) this.keys.clear(); };
    window.addEventListener('keydown', this._onKeyDown, { passive: false });
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('mousemove', this._onMouseMove);
    this.dom.addEventListener('click', () => { if (this.active && document.pointerLockElement !== this.dom) this.dom.requestPointerLock?.(); });
    document.addEventListener('pointerlockchange', this._onPointerLock);
  }

  toggle() { this.active ? this.exit() : this.enter(); }

  enter() {
    const D = this.getWorld();
    if (!D?.geo) return;
    this.active = true;
    this.keys.clear();
    this.buildCollisionIndex(D);
    this.rig.tween = null;
    this.rig.cine = null;
    this.rig.controls.autoRotate = false;
    this.rig.controls.enabled = false;
    this.player.set(this.camera.position.x, this.camera.position.y, this.camera.position.z);
    let restored = false;
    try {
      const saved = JSON.parse(localStorage.getItem(this.saveKey) || 'null');
      if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.z) && D.geo.inCity(saved.x,saved.z) && this.isWalkable(D.geo,saved.x,saved.z)) {
        this.player.x=saved.x; this.player.z=saved.z;
        this.yaw=Number.isFinite(saved.yaw)?saved.yaw:0;
        this.pitch=Number.isFinite(saved.pitch)?saved.pitch:0;
        this.thirdPerson=!!saved.thirdPerson;
        restored=true;
      }
    } catch {}
    if (!restored && this.camera.position.y > D.geo.height(this.player.x, this.player.z) + 12) {
      this.player.x = this.rig.controls.target.x;
      this.player.z = this.rig.controls.target.z;
    }
    if (!this.isWalkable(D.geo, this.player.x, this.player.z)) {
      let found = false;
      for (let r = 2; r <= 50 && !found; r += 2) {
        for (let a = 0; a < Math.PI * 2; a += Math.PI / 12) {
          const x = this.player.x + Math.cos(a) * r;
          const z = this.player.z + Math.sin(a) * r;
          if (this.isWalkable(D.geo, x, z)) { this.player.x = x; this.player.z = z; found = true; break; }
        }
      }
    }
    this.player.y = D.geo.height(this.player.x, this.player.z);
    if (!restored) {
      const dir = this.camera.getWorldDirection(new THREE.Vector3());
      this.yaw = Math.atan2(-dir.x, -dir.z);
      this.pitch = THREE.MathUtils.clamp(Math.asin(THREE.MathUtils.clamp(dir.y, -1, 1)), -1.15, 1.15);
      this.thirdPerson = false;
    }
    this.avatar.visible = false;
    this.modeEl.textContent = this.thirdPerson ? '第三人称' : '第一人称';
    this.avatar.visible = this.thirdPerson;
    if (this.thirdPerson) this.applyThirdPersonCamera(1/60); else this.applyFirstPersonCamera();
    this.hud.classList.add('active');
    this.dom.style.cursor = 'none';
    this.dom.requestPointerLock?.();
    this.toast('漫游模式已开启 · 靠近地标按 E 互动');
  }

  exit() {
    this.active = false;
    this.keys.clear();
    this.velocity = 0;
    this.saveProgress();
    this.avatar.visible = false;
    this.hud.classList.remove('active');
    this.rig.controls.enabled = true;
    this.rig.controls.target.copy(this.camera.position).add(this.camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(10));
    this.rig.controls.update();
    this.dom.style.cursor = '';
    if (document.pointerLockElement === this.dom) document.exitPointerLock?.();
    this.toast('已退出城市漫游');
  }

  buildCollisionIndex(D) {
    const source = D.S?.bldMeta, fill = D.S?.fill;
    if (this.source === source && this.fillSource === fill) return;
    this.cells.clear();
    this.source = source; this.fillSource = fill;
    const add = (x, z, ux, uz, w, d) => {
      const len = Math.hypot(ux, uz) || 1; ux /= len; uz /= len;
      const vx = -uz, vz = ux;
      const ex = Math.abs(ux) * w * 0.5 + Math.abs(vx) * d * 0.5 + PLAYER_RADIUS;
      const ez = Math.abs(uz) * w * 0.5 + Math.abs(vz) * d * 0.5 + PLAYER_RADIUS;
      const item = { x, z, ux, uz, vx, vz, hw: w * 0.5, hd: d * 0.5 };
      for (let ix = Math.floor((x-ex)/CELL); ix <= Math.floor((x+ex)/CELL); ix++) {
        for (let iz = Math.floor((z-ez)/CELL); iz <= Math.floor((z+ez)/CELL); iz++) {
          const key = ix + ',' + iz;
          let bucket = this.cells.get(key);
          if (!bucket) this.cells.set(key, bucket = []);
          bucket.push(item);
        }
      }
    };
    if (source) for (let o = 0; o < source.length; o += BLD.N) {
      add(source[o+BLD.CX], source[o+BLD.CZ], source[o+BLD.UX], source[o+BLD.UZ],
        Math.max(1,source[o+BLD.W]), Math.max(1,source[o+BLD.D]));
    }
    if (fill) for (let o = 0; o < fill.length; o += FILL.N) {
      add(fill[o+FILL.X], fill[o+FILL.Z], fill[o+FILL.UX], fill[o+FILL.UZ],
        Math.max(1,fill[o+FILL.W]), Math.max(1,fill[o+FILL.D]));
    }
  }

  collides(x, z) {
    const bucket = this.cells.get(Math.floor(x/CELL) + ',' + Math.floor(z/CELL));
    if (!bucket) return false;
    for (const b of bucket) {
      const dx=x-b.x, dz=z-b.z;
      if (Math.abs(dx*b.ux+dz*b.uz) < b.hw+PLAYER_RADIUS &&
          Math.abs(dx*b.vx+dz*b.vz) < b.hd+PLAYER_RADIUS) return true;
    }
    return false;
  }

  isWalkable(geo, x, z) {
    return geo.inCity(x, z, 30) && geo.sdAll(x, z) > 1.5 && !this.collides(x, z);
  }

  applyRotation() {
    this._euler.set(this.pitch, this.yaw, 0, 'YXZ');
    this.camera.quaternion.setFromEuler(this._euler);
  }

  applyFirstPersonCamera() {
    const D = this.getWorld();
    this.camera.position.set(this.player.x, (D?.geo.height(this.player.x,this.player.z) || 0)+this.eyeHeight, this.player.z);
    this.applyRotation();
    this.rig.controls.target.copy(this.camera.position).add(this.camera.getWorldDirection(this._forward).multiplyScalar(10));
  }

  applyThirdPersonCamera(dt) {
    const D = this.getWorld();
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    const fx = -Math.sin(this.yaw)*cp, fz = -Math.cos(this.yaw)*cp;
    this._camTarget.set(this.player.x, this.player.y+1.35, this.player.z);
    this._camDesired.set(this.player.x-fx*5.6, this.player.y+2.65+sp*1.4, this.player.z-fz*5.6);
    // 镜头自身也做建筑避让，避免第三人称相机钻进墙体。
    const steps = 12;
    let safe = 1;
    for (let i=1;i<=steps;i++) {
      const t=i/steps;
      const x=THREE.MathUtils.lerp(this.player.x,this._camDesired.x,t);
      const z=THREE.MathUtils.lerp(this.player.z,this._camDesired.z,t);
      if (!this.isWalkable(D.geo,x,z)) { safe=Math.max(0.12,(i-1)/steps); break; }
    }
    this._camDesired.lerpVectors(this._camTarget,this._camDesired,safe);
    this.camera.position.lerp(this._camDesired, 1-Math.exp(-10*dt));
    this.camera.lookAt(this._camTarget);
    this.rig.controls.target.copy(this._camTarget);
  }

  scanLandmark(now, D) {
    if (now-this.lastLandmarkScan < 450) return;
    this.lastLandmarkScan=now;
    let best=null, bestD=42*42;
    for (const p of D.landmarks || []) {
      const dx=p.x-this.player.x, dz=p.z-this.player.z, d=dx*dx+dz*dz;
      if (d<bestD) { bestD=d; best=p; }
    }
    this.nearLandmark=best;
    if (best) {
      const distance=Math.sqrt(bestD);
      this.nearEl.textContent=`附近地标：${best.name || '城市地标'} · ${Math.round(distance)} m · 按 E 查看`;
      this.nearEl.classList.add('near');
    } else {
      this.nearEl.textContent='自由探索 · 靠近城市地标可进行互动';
      this.nearEl.classList.remove('near');
    }
  }

  setDestination(x, z) {
    const D=this.getWorld();
    if(!this.active || !D?.geo || !D.geo.inCity(x,z)) return;
    this.destination={x,z};
    this.destinationEl.textContent='目的地已设置 · 正在显示直线距离';
    this.toast('目的地已设置');
  }

  interact() {
    if (!this.nearLandmark) { this.toast('附近没有可互动的地标'); return; }
    const p=this.nearLandmark;
    const detail=p.sub || p.description || p.kind || '广州城市地标';
    this.toast(`${p.name || '城市地标'} · ${detail}`);
  }

  saveProgress() {
    try { localStorage.setItem(this.saveKey, JSON.stringify({x:this.player.x,z:this.player.z,yaw:this.yaw,pitch:this.pitch,thirdPerson:this.thirdPerson,updatedAt:Date.now()})); } catch {}
  }

  update(dt, now=performance.now()) {
    if (!this.active) return;
    const D=this.getWorld(), geo=D?.geo;
    if (!geo) return;
    const fx=-Math.sin(this.yaw), fz=-Math.cos(this.yaw);
    this._forward.set(fx,0,fz);
    this._right.set(-fz,0,fx);
    this._move.set(0,0,0);
    if(this.keys.has('KeyW')) this._move.add(this._forward);
    if(this.keys.has('KeyS')) this._move.sub(this._forward);
    if(this.keys.has('KeyD')) this._move.add(this._right);
    if(this.keys.has('KeyA')) this._move.sub(this._right);
    const moving=this._move.lengthSq()>0;
    const sprint=this.keys.has('ShiftLeft')||this.keys.has('ShiftRight');
    if(moving) {
      this._move.normalize().multiplyScalar((sprint?RUN:WALK)*Math.min(dt,0.05));
      const steps=Math.max(1,Math.ceil(this._move.length()/0.28));
      const sx=this._move.x/steps, sz=this._move.z/steps;
      for(let i=0;i<steps;i++) {
        const nx=this.player.x+sx, nz=this.player.z+sz;
        if(this.isWalkable(geo,nx,nz)){this.player.x=nx;this.player.z=nz;}
        else {
          if(this.isWalkable(geo,nx,this.player.z)) this.player.x=nx;
          if(this.isWalkable(geo,this.player.x,nz)) this.player.z=nz;
        }
      }
    }
    this.velocity=moving?(sprint?RUN:WALK):0;
    this.saveAccumulator += dt;
    if(this.saveAccumulator >= 5) { this.saveAccumulator=0; this.saveProgress(); }
    this.player.y=geo.height(this.player.x,this.player.z);
    this.avatar.position.set(this.player.x,this.player.y,this.player.z);
    this.avatar.rotation.y=this.yaw;
    const bob=moving?Math.sin(now*0.012)*(sprint?0.055:0.025):0;
    this.avatar.position.y+=bob;
    if(this.thirdPerson) this.applyThirdPersonCamera(dt);
    else this.applyFirstPersonCamera();
    this.speedEl.textContent=(this.velocity).toFixed(1);
    this.coordEl.textContent=`${this.player.x.toFixed(0)}, ${this.player.z.toFixed(0)}`;
    this.scanLandmark(now,D);
    if(this.destination) {
      const dx=this.destination.x-this.player.x, dz=this.destination.z-this.player.z;
      const distance=Math.hypot(dx,dz);
      const bearing=Math.atan2(-dx,-dz);
      const relative=THREE.MathUtils.euclideanModulo(bearing-this.yaw+Math.PI,Math.PI*2)-Math.PI;
      this.destinationEl.textContent=distance<12?'已到达目的地':\`目的地 · \${(distance/1000).toFixed(distance>1000?2:0)} \${distance>1000?'km':'m'} · 方向 \${Math.round(relative*180/Math.PI)}°\`;
      if(distance<12)this.destination=null;
    }
  }

  toast(message) {
    const el=document.getElementById('toast');
    if(!el)return;
    el.textContent=message; el.classList.remove('hidden');
    clearTimeout(this.toastTimer);
    this.toastTimer=setTimeout(()=>el.classList.add('hidden'),2600);
  }
}
