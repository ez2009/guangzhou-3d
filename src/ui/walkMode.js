// 第一人称步行控制：F 进入/退出，WASD 移动，Shift 奔跑，鼠标控制视角，Esc 释放鼠标。
// 当前版本使用地形与水体距离场约束移动；建筑实体碰撞将在后续空间索引阶段接入。
import * as THREE from 'three';

export class WalkMode {
  constructor(camera, rig, dom, getGeo) {
    this.camera = camera;
    this.rig = rig;
    this.dom = dom;
    this.getGeo = getGeo;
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
      if (this.active && document.pointerLockElement !== this.dom) {
        this.keys.clear();
      }
    };
    window.addEventListener('keydown', this._onKeyDown, { passive: false });
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('mousemove', this._onMouseMove);
    document.addEventListener('pointerlockchange', this._onPointerLock);
  }

  toggle() {
    if (this.active) this.exit();
    else this.enter();
  }

  enter() {
    const geo = this.getGeo();
    if (!geo) return;
    this.active = true;
    this.keys.clear();
    this.rig.tween = null;
    this.rig.cine = null;
    this.rig.controls.autoRotate = false;
    this.rig.controls.enabled = false;
    const target = this.rig.controls.target;
    // 从高空/远景切换时，以当前观察目标作为落脚点，避免直接从空中开始。
    if (this.camera.position.y > geo.height(this.camera.position.x, this.camera.position.z) + 12) {
      this.camera.position.x = target.x;
      this.camera.position.z = target.z;
    }
    const ground = geo.height(this.camera.position.x, this.camera.position.z);
    this.camera.position.y = ground + this.eyeHeight;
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

  applyRotation() {
    this._euler.set(this.pitch, this.yaw, 0, 'YXZ');
    this.camera.quaternion.setFromEuler(this._euler);
  }

  update(dt) {
    if (!this.active) return;
    const geo = this.getGeo();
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
      // 水体与地形边缘保护：不允许走入水域；保留 1.2 m 安全边距。
      if (geo.sdAll(this._next.x, this._next.z) > 1.2) {
        this.camera.position.x = this._next.x;
        this.camera.position.z = this._next.z;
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
