// 第一/三人称步行控制：F 进入/退出，WASD 移动，Shift 奔跑，鼠标控制视角。
// 使用真实建筑与程序补全建筑的 OBB 空间索引进行碰撞，支持沿墙滑动。
import * as THREE from 'three';
import { BLD, FILL } from '../world/schema.js';

const CELL = 48;
const PLAYER_RADIUS = 0.62;
const COLLISION_EPS = 0.08;

export class WalkMode {
  constructor(camera, rig, dom, getWorld) {
    this.camera = camera;
    this.rig = rig;
    this.dom = dom;
    this.getWorld = getWorld;
    this.active = false;
    this.keys = new Set();
    this.yaw = 0;
    this.pitch = 0;
    this.sensitivity = 0.0022;
    this.walkSpeed = 5.0;
    this.runSpeed = 9.0;
    this.eyeHeight = 1.72;
    this._forward = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._move = new THREE.Vector3();
    this._next = new THREE.Vector3();
    this._euler = new THREE.Euler(0, 0, 0, 'YXZ');
    this._collisionSource = null;
    this._cells = new Map();
    this._onKeyDown = (e) => {
      if (!this.active) return;
      if (['KeyW','KeyA','KeyS','KeyD','ShiftLeft','ShiftRight'].includes(e.code)) {
        this.keys.add(e.code);
        e.preventDefault();
      }
    };
    this._onKeyUp = (e) => this.keys.delete(e.code);
    this._onMouseMove = (e) => {
      if (!this.active || document.pointerLockElement !== this.dom) return;
      this.yaw -= e.movementX * this.sensitivity;
      this.pitch -= e.movementY * this.sensitivity;
      this.pitch = THREE.MathUtils.clamp(this.pitch, -Math.PI * 0.47, Math.PI * 0.47);
      this.applyRotation();
    };
    this._onPointerLock = () => {
      if (this.active && document.pointerLockElement !== this.dom) this.keys.clear();
    };
    window.addEventListener('keydown', this._onKeyDown, { passive: false });
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('mousemove', this._onMouseMove);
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
    const target = this.rig.controls.target;
    if (this.camera.position.y > D.geo.height(this.camera.position.x, this.camera.position.z) + 12) {
      this.camera.position.x = target.x;
      this.camera.position.z = target.z;
    }
    // 若预设机位恰好落在建筑内部，向最近的可行走位置寻找落脚点。
    if (this.collides(this.camera.position.x, this.camera.position.z)) {
      let found = false;
      for (let r = 2; r <= 36 && !found; r += 2) {
        for (let a = 0; a < Math.PI * 2; a += Math.PI / 8) {
          const x = this.camera.position.x + Math.cos(a) * r;
          const z = this.camera.position.z + Math.sin(a) * r;
          if (this.isWalkable(D.geo, x, z)) {
            this.camera.position.x = x;
            this.camera.position.z = z;
            found = true;
            break;
          }
        }
      }
    }
    this.camera.position.y = D.geo.height(this.camera.position.x, this.camera.position.z) + this.eyeHeight;
    const direction = this.camera.getWorldDirection(new THREE.Vector3());
    this.yaw = Math.atan2(-direction.x, -direction.z);
    this.pitch = Math.asin(THREE.MathUtils.clamp(direction.y, -1, 1));
    this.applyRotation();
    this.rig.controls.target.copy(this.camera.position).add(this.camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(10));
    this.dom.style.cursor = 'none';
    this.dom.requestPointerLock?.();
    this.toast('步行模式 · WASD 移动 · Shift 奔跑 · F 退出 · Esc 释放鼠标');
  }

  exit() {
    this.active = false;
    this.keys.clear();
    this.rig.controls.enabled = true;
    this.rig.controls.target.copy(this.camera.position).add(this.camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(10));
    this.rig.controls.update();
    this.dom.style.cursor = '';
    if (document.pointerLockElement === this.dom) document.exitPointerLock?.();
    this.toast('已退出步行模式');
  }

  buildCollisionIndex(D) {
    const source = D.S?.bldMeta;
    const fill = D.S?.fill;
    if (this._collisionSource === source && this._fillSource === fill) return;
    this._cells.clear();
    this._collisionSource = source;
    this._fillSource = fill;
    const add = (x, z, ux, uz, w, d) => {
      const len = Math.hypot(ux, uz) || 1;
      ux /= len; uz /= len;
      const vx = -uz, vz = ux;
      const ex = Math.abs(ux) * w * 0.5 + Math.abs(vx) * d * 0.5 + PLAYER_RADIUS;
      const ez = Math.abs(uz) * w * 0.5 + Math.abs(vz) * d * 0.5 + PLAYER_RADIUS;
      const item = { x, z, ux, uz, vx, vz, hw: w * 0.5, hd: d * 0.5 };
      const x0 = Math.floor((x - ex) / CELL), x1 = Math.floor((x + ex) / CELL);
      const z0 = Math.floor((z - ez) / CELL), z1 = Math.floor((z + ez) / CELL);
      for (let ix = x0; ix <= x1; ix++) for (let iz = z0; iz <= z1; iz++) {
        const key = ix + ',' + iz;
        let bucket = this._cells.get(key);
        if (!bucket) this._cells.set(key, bucket = []);
        bucket.push(item);
      }
    };
    if (source) {
      for (let o = 0; o < source.length; o += BLD.N) {
        add(source[o + BLD.CX], source[o + BLD.CZ], source[o + BLD.UX], source[o + BLD.UZ],
          Math.max(1, source[o + BLD.W]), Math.max(1, source[o + BLD.D]));
      }
    }
    // 补全建筑同样参与碰撞，避免穿过没有 OSM 建筑轮廓的街区。
    if (fill) {
      for (let o = 0; o < fill.length; o += FILL.N) {
        add(fill[o + FILL.X], fill[o + FILL.Z], fill[o + FILL.UX], fill[o + FILL.UZ],
          Math.max(1, fill[o + FILL.W]), Math.max(1, fill[o + FILL.D]));
      }
    }
  }

  collides(x, z) {
    const bucket = this._cells.get(Math.floor(x / CELL) + ',' + Math.floor(z / CELL));
    if (!bucket) return false;
    for (const b of bucket) {
      const dx = x - b.x, dz = z - b.z;
      const lx = Math.abs(dx * b.ux + dz * b.uz);
      const lz = Math.abs(dx * b.vx + dz * b.vz);
      if (lx < b.hw + PLAYER_RADIUS && lz < b.hd + PLAYER_RADIUS) return true;
    }
    return false;
  }

  isWalkable(geo, x, z) {
    return geo.sdAll(x, z) > 1.2 && !this.collides(x, z);
  }

  applyRotation() {
    this._euler.set(this.pitch, this.yaw, 0, 'YXZ');
    this.camera.quaternion.setFromEuler(this._euler);
  }

  update(dt) {
    if (!this.active) return;
    const D = this.getWorld();
    const geo = D?.geo;
    if (!geo) return;
    const forward = this.camera.getWorldDirection(this._forward);
    forward.y = 0;
    forward.normalize();
    this._right.crossVectors(forward, this.camera.up).normalize();
    this._move.set(0, 0, 0);
    if (this.keys.has('KeyW')) this._move.add(forward);
    if (this.keys.has('KeyS')) this._move.sub(forward);
    if (this.keys.has('KeyD')) this._move.add(this._right);
    if (this.keys.has('KeyA')) this._move.sub(this._right);
    if (this._move.lengthSq() > 0) {
      this._move.normalize().multiplyScalar((this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') ? this.runSpeed : this.walkSpeed) * Math.min(dt, 0.05));
      this._next.copy(this.camera.position).add(this._move);
      // 分轴尝试，撞墙时沿墙滑动；短步进防止高速移动穿过窄墙。
      const steps = Math.max(1, Math.ceil(this._move.length() / 0.35));
      const sx = this._move.x / steps, sz = this._move.z / steps;
      for (let i = 0; i < steps; i++) {
        const nx = this.camera.position.x + sx;
        const nz = this.camera.position.z + sz;
        if (this.isWalkable(geo, nx, nz)) {
          this.camera.position.x = nx;
          this.camera.position.z = nz;
        } else {
          if (this.isWalkable(geo, nx, this.camera.position.z)) this.camera.position.x = nx;
          if (this.isWalkable(geo, this.camera.position.x, nz)) this.camera.position.z = nz;
        }
      }
    }
    this.camera.position.y = geo.height(this.camera.position.x, this.camera.position.z) + this.eyeHeight;
    this.rig.controls.target.copy(this.camera.position).add(this.camera.getWorldDirection(this._forward).multiplyScalar(10));
  }

  toast(message) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = message;
    el.classList.remove('hidden');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
  }
}
