// 3D talking head built from a face scan.
// The bust is a depth-mapped surface cut out of the scan photo; the face itself is the
// 468-point MediaPipe mesh, so eyelids and lips are the person's real skin being moved.
import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.min.js';
import { TRIS } from './mesh-data.js';

export const OVAL = [10,338,297,332,284,251,389,356,454,323,361,288,397,365,379,378,400,377,152,148,176,149,150,136,172,58,132,93,234,127,162,21,54,103,67,109];
export const STABLE = [10,151,9,8,168,6,197,195,5,4,1,234,454,127,356,21,251,54,284,103,332];
const INNER_LIP = [78,191,80,81,82,13,312,311,310,415,308,324,318,402,317,14,87,178,88,95];
const LID = { // upper lid -> lower lid pairs, plus crease row
  up: [246,161,160,159,158,157,173, 466,388,387,386,385,384,398],
  lo: [7,163,144,145,153,154,155, 249,390,373,374,380,381,382],
  cr: [247,30,29,27,28,56,190, 467,260,259,257,258,286,414],
};
const BROWS = [70,63,105,66,107,55,65,52,53,46,300,293,334,296,336,285,295,282,283,276];
const CORNERS = [61,291,78,308,62,292,76,306,184,408,185,409,40,270];
const N = 478;
const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

const VERT = `
attribute float fade; varying vec2 vUv; varying float vFade; varying vec3 vN; varying vec3 vV;
void main(){ vUv=uv; vFade=fade; vec4 mv=modelViewMatrix*vec4(position,1.); vV=-mv.xyz; vN=normalize(normalMatrix*normal); gl_Position=projectionMatrix*mv; }`;
const FRAG = `
uniform sampler2D map; uniform vec3 accent; uniform float holo; uniform float time;
varying vec2 vUv; varying float vFade; varying vec3 vN; varying vec3 vV;
void main(){
  vec4 t=texture2D(map,vUv); float a=t.a*vFade; if(a<0.03) discard;
  vec3 Nn=normalize(vN), V=normalize(vV);
  float l=clamp(dot(Nn,normalize(vec3(-.35,.45,1.))),0.,1.);
  vec3 c=t.rgb*(0.84+0.2*l);
  float r=pow(1.-clamp(abs(dot(Nn,V)),0.,1.),2.6);
  c+=accent*r*(0.12+0.1*holo)*vFade;
  c+=accent*0.035*holo*step(0.5,fract(gl_FragCoord.y*0.22-time*1.6));
  gl_FragColor=vec4(c,a);
  #include <colorspace_fragment>
}`;
const CAV_FRAG = `
uniform float top; uniform float bot; uniform float alpha; varying float vY; varying float vE; varying float vH;
void main(){
  float t=clamp((top-vY)/max(top-bot,1e-4),0.,1.);
  float side=1.-0.55*vH*vH;
  vec3 teeth=vec3(.52,.49,.45)*side*mix(1.,.45,smoothstep(.0,.2,t));
  vec3 dark=vec3(.012,.003,.005); vec3 tongue=vec3(.16,.035,.045)*side;
  float tb=1.-smoothstep(.12,.24,t);
  vec3 c=mix(dark,teeth,tb); c=mix(c,tongue,smoothstep(.7,.95,t)*.85);
  c*=mix(1.,.3,smoothstep(.45,1.,vE));
  gl_FragColor=vec4(c,alpha);
  #include <colorspace_fragment>
}`;

const MOUTH_FRAG = `
uniform sampler2D map; uniform float alpha; varying vec2 vUv; varying float vE;
void main(){
  vec3 c=texture2D(map,vUv).rgb;
  c*=mix(1.,.55,smoothstep(.6,1.,vE));
  gl_FragColor=vec4(c,alpha);
  #include <colorspace_fragment>
}`;

export class Head3D {
  constructor() {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.setClearColor(0x000000, 0);
    this.canvas = this.renderer.domElement;
    this.canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block';
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(26, 3 / 4, 0.05, 60);
    this.accent = new THREE.Color('#8b5cf6');
    this.uni = { accent: { value: this.accent }, holo: { value: 1 }, time: { value: 0 } };
    this.state = { speaking: false, listening: false, thinking: false };
    this.w = { open: 0, round: 0, wide: 0, blink: 0, brows: 0, smile: 0 };
    this.view = { h: 3, y: 0, w: 2 };
    this.nextBlink = 2000; this.blinkAt = -1e9; this.nod = 0; this.mood = 0;
    this.ro = new ResizeObserver(() => this.resize());
    this.loop = this.loop.bind(this);
    this.buildPlaceholder();
  }
  setAccent(hex) { this.accent.set(hex); if (this.ph) this.ph.material.color.set(hex); }
  setHolo(on) { this.uni.holo.value = on ? 1 : 0; }
  mount(host) {
    if (!host) { this.stop(); return; }
    if (this.canvas.parentNode !== host) host.prepend(this.canvas);
    this.host = host; this.ro.disconnect(); this.ro.observe(host); this.resize(); this.start();
  }
  start() { if (!this.raf) { this.last = performance.now(); this.raf = requestAnimationFrame(this.loop); } }
  stop() { cancelAnimationFrame(this.raf); this.raf = 0; }
  resize() {
    const h = this.host; if (!h) return; const W = h.clientWidth, H = h.clientHeight; if (!W || !H) return;
    this.renderer.setSize(W, H, false); this.camera.aspect = W / H; this.fit();
  }
  fit() {
    const c = this.camera, v = this.view, f = Math.tan(THREE.MathUtils.degToRad(c.fov / 2));
    let hh = v.h / 2; if (hh * c.aspect < v.w / 2) hh = v.w / 2 / c.aspect;
    c.position.set(0, v.y, hh / f + 0.6); c.lookAt(0, v.y, 0); c.updateProjectionMatrix();
  }

  /* ---------- placeholder hologram when no scan exists ---------- */
  buildPlaceholder() {
    const n = 2600, p = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const u = Math.random() * 2 - 1, a = Math.random() * Math.PI * 2, q = Math.sqrt(1 - u * u);
      let x = q * Math.cos(a) * 0.62, y = u * 0.82, z = q * Math.sin(a) * 0.7;
      if (y < -0.45) { x *= 0.75; }
      p.set([x, y, z], i * 3);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(p, 3));
    this.ph = new THREE.Points(g, new THREE.PointsMaterial({ color: this.accent, size: 0.018, transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending }));
    const eye = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.phEyes = [-0.22, 0.22].map(x => { const m = new THREE.Mesh(new THREE.SphereGeometry(0.06, 16, 12), eye); m.position.set(x, 0.12, 0.62); m.scale.z = 0.3; this.ph.add(m); return m; });
    this.phMouth = new THREE.Mesh(new THREE.TorusGeometry(0.14, 0.012, 8, 40), eye); this.phMouth.position.set(0, -0.36, 0.6); this.ph.add(this.phMouth);
    this.scene.add(this.ph); this.view = { h: 2.4, y: 0, w: 1.8 };
  }

  /* ---------- build the 3D head from a scan ---------- */
  async setScan(scan) {
    if (this.head) { this.scene.remove(this.head); this.head.traverse(o => { o.geometry?.dispose(); o.material?.dispose?.(); }); this.head = null; this.tex?.dispose(); }
    this.ph.visible = !scan;
    if (!scan) { this.view = { h: 2.4, y: 0, w: 1.8 }; this.fit(); return; }
    const img = new Image(); img.src = scan.photo; await img.decode();
    const tex = new THREE.Texture(img); tex.colorSpace = THREE.SRGBColorSpace; tex.needsUpdate = true; tex.minFilter = THREE.LinearMipmapLinearFilter; tex.anisotropy = 4; this.tex = tex;
    const W = scan.w, H = scan.h, L = scan.neutral, zs = scan.zScale || 1;
    const fw = Math.hypot(L[234 * 3] - L[454 * 3], L[234 * 3 + 1] - L[454 * 3 + 1]), s = 1 / fw;
    const cx = L[168 * 3], cy = L[168 * 3 + 1], cz = L[168 * 3 + 2];
    const toW = (X, Y, Z) => [(X - cx) * s, -(Y - cy) * s, -(Z - cz) * s * zs];
    const N3 = new Float32Array(N * 3), uv = new Float32Array(N * 2);
    for (let i = 0; i < N; i++) { N3.set(toW(L[i * 3], L[i * 3 + 1], L[i * 3 + 2]), i * 3); uv[i * 2] = L[i * 3] / W; uv[i * 2 + 1] = 1 - L[i * 3 + 1] / H; }
    this.N3 = N3;
    const g = i => [N3[i * 3], N3[i * 3 + 1], N3[i * 3 + 2]];
    this.lipY = g(13)[1]; this.gap0 = Math.hypot(g(13)[1] - g(14)[1], g(13)[2] - g(14)[2]); this.chinY = g(152)[1]; this.noseY = g(1)[1];
    const eyeL = g(159), eyeR = g(386); this.eyeY = (eyeL[1] + eyeR[1]) / 2;

    // expression shapes: the person's own captured expressions, cleaned and limited to the right region
    this.D = {};
    const region = {
      open: (x, y) => (y < this.noseY ? sm(this.noseY, this.noseY - 0.06, y) : 0),
      round: (x, y) => (y < this.noseY ? sm(this.noseY, this.noseY - 0.06, y) : 0),
      wide: (x, y) => (y < this.eyeY - 0.05 ? sm(this.eyeY - 0.05, this.eyeY - 0.15, y) : 0),
      smile: (x, y) => (y < this.eyeY + 0.05 ? 1 : 0),
      blink: (x, y) => { const d = Math.min(Math.hypot(x - eyeL[0], y - eyeL[1]), Math.hypot(x - eyeR[0], y - eyeR[1])); return sm(0.24, 0.12, d); },
      brows: (x, y) => sm(this.eyeY - 0.04, this.eyeY + 0.06, y),
    };
    const morphs = scan.morphs || {};
    const fromScan = (k, M) => {
      const d = new Float32Array(N * 3);
      for (let i = 0; i < N; i++) {
        const w = toW(M[i * 3], M[i * 3 + 1], M[i * 3 + 2]); const x = N3[i * 3], y = N3[i * 3 + 1];
        const r = region[k](x, y);
        for (let a = 0; a < 3; a++) { let v = (w[a] - N3[i * 3 + a]) * r; if (Math.abs(v) < 0.003) v = 0; d[i * 3 + a] = v; }
      }
      return d;
    };
    for (const k of ['open', 'round', 'smile', 'blink', 'brows']) this.D[k] = morphs[k] ? fromScan(k, morphs[k]) : this.synth(k);
    // "wide" (ee) = a slice of the smile without the cheek raise
    this.D.wide = morphs.smile ? fromScan('wide', morphs.smile) : this.synth('wide');
    this.D.blink = this.cleanBlink(this.D.blink);

    // face mesh
    const fade = new Float32Array(N).fill(1);
    { const adj = Array.from({ length: N }, () => new Set());
      for (let i = 0; i < TRIS.length; i += 3) { const a = TRIS[i], b = TRIS[i + 1], c = TRIS[i + 2]; adj[a].add(b).add(c); adj[b].add(a).add(c); adj[c].add(a).add(b); }
      const lvl = new Int8Array(N).fill(9); let fr = OVAL.slice(); fr.forEach(i => lvl[i] = 0);
      for (let k = 1; k < 4; k++) { const nx = []; fr.forEach(i => adj[i].forEach(j => { if (lvl[j] > k) { lvl[j] = k; nx.push(j); } })); fr = nx; }
      for (let i = 0; i < N; i++) fade[i] = [0, 0.45, 0.85, 1][Math.min(3, lvl[i])]; }
    const fg = new THREE.BufferGeometry();
    fg.setAttribute('position', new THREE.BufferAttribute(N3.slice(), 3));
    fg.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    fg.setAttribute('fade', new THREE.BufferAttribute(fade, 1));
    fg.setIndex(new THREE.BufferAttribute(TRIS, 1)); fg.computeVertexNormals();
    const mat = () => new THREE.ShaderMaterial({ uniforms: { map: { value: tex }, ...this.uni }, vertexShader: VERT, fragmentShader: FRAG, transparent: true, side: THREE.DoubleSide });
    const face = new THREE.Mesh(fg, mat()); face.material.polygonOffset = true; face.material.polygonOffsetFactor = -2; face.material.polygonOffsetUnits = -4; face.renderOrder = 2;

    // mouth interior
    const cg = new THREE.BufferGeometry(); const cp = new Float32Array((INNER_LIP.length + 1) * 3); cg.setAttribute('position', new THREE.BufferAttribute(cp, 3));
    const ce = new Float32Array(INNER_LIP.length + 1).fill(1); ce[INNER_LIP.length] = 0; cg.setAttribute('edge', new THREE.BufferAttribute(ce, 1));
    const lx = INNER_LIP.map(i => N3[i * 3]), lmin = Math.min(...lx), lmax = Math.max(...lx); const ch = new Float32Array(INNER_LIP.length + 1); INNER_LIP.forEach((i, j) => ch[j] = (N3[i * 3] - lmin) / (lmax - lmin) * 2 - 1); cg.setAttribute('hx', new THREE.BufferAttribute(ch, 1));
    const ci = []; for (let i = 0; i < INNER_LIP.length; i++) ci.push(INNER_LIP.length, i, (i + 1) % INNER_LIP.length); cg.setIndex(ci);
    let cavMat;
    if (scan.mouth?.img && scan.mouth.uv?.length === INNER_LIP.length) {
      // the person's own mouth (teeth, tongue) from the "ahh" pose, mapped inside the lips
      const mi = new Image(); mi.src = scan.mouth.img; await mi.decode().catch(() => {});
      const mt = new THREE.Texture(mi); mt.colorSpace = THREE.SRGBColorSpace; mt.needsUpdate = true; this.mouthTex = mt;
      const muv = new Float32Array((INNER_LIP.length + 1) * 2); let ux = 0, uy = 0;
      scan.mouth.uv.forEach(([u, v], j) => { muv[j * 2] = u; muv[j * 2 + 1] = v; ux += u; uy += v; });
      muv[INNER_LIP.length * 2] = ux / INNER_LIP.length; muv[INNER_LIP.length * 2 + 1] = uy / INNER_LIP.length;
      cg.setAttribute('uv', new THREE.BufferAttribute(muv, 2));
      cavMat = new THREE.ShaderMaterial({ uniforms: { map: { value: mt }, top: { value: 0 }, bot: { value: 0 }, alpha: { value: 0 } }, vertexShader: 'attribute float edge; varying vec2 vUv; varying float vE; void main(){ vUv=uv; vE=edge; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }', fragmentShader: MOUTH_FRAG, depthTest: false, depthWrite: false, transparent: true, side: THREE.DoubleSide });
    } else {
      cavMat = new THREE.ShaderMaterial({ uniforms: { top: { value: 0 }, bot: { value: 0 }, alpha: { value: 0 } }, vertexShader: 'attribute float edge; attribute float hx; varying float vY; varying float vE; varying float vH; void main(){ vY=position.y; vE=edge; vH=hx; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }', fragmentShader: CAV_FRAG, depthTest: false, depthWrite: false, transparent: true, side: THREE.DoubleSide });
    }
    const cav = new THREE.Mesh(cg, cavMat);
    cav.renderOrder = 1; cav.frustumCulled = false;

    // depth-mapped bust (hair, ears, neck, shoulders) behind the face mesh
    const cols = 120, rows = Math.round(cols * H / W), nv = (cols + 1) * (rows + 1);
    const bz = new Float32Array(nv).fill(NaN), bp = new Float32Array(nv * 3), buv = new Float32Array(nv * 2);
    const gx = W / cols, gy = H / rows;
    for (let t = 0; t < TRIS.length; t += 3) {
      const a = TRIS[t], b = TRIS[t + 1], c = TRIS[t + 2];
      const ax = L[a * 3], ay = L[a * 3 + 1], bx = L[b * 3], by = L[b * 3 + 1], qx = L[c * 3], qy = L[c * 3 + 1];
      const den = (by - qy) * (ax - qx) + (qx - bx) * (ay - qy); if (Math.abs(den) < 1e-6) continue;
      const i0 = Math.max(0, Math.floor(Math.min(ax, bx, qx) / gx)), i1 = Math.min(cols, Math.ceil(Math.max(ax, bx, qx) / gx));
      const j0 = Math.max(0, Math.floor(Math.min(ay, by, qy) / gy)), j1 = Math.min(rows, Math.ceil(Math.max(ay, by, qy) / gy));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const px = i * gx, py = j * gy;
        const l1 = ((by - qy) * (px - qx) + (qx - bx) * (py - qy)) / den, l2 = ((qy - ay) * (px - qx) + (ax - qx) * (py - qy)) / den, l3 = 1 - l1 - l2;
        if (l1 < -0.01 || l2 < -0.01 || l3 < -0.01) continue;
        bz[j * (cols + 1) + i] = l1 * N3[a * 3 + 2] + l2 * N3[b * 3 + 2] + l3 * N3[c * 3 + 2];
      }
    }
    let ox = 0, oy = 0, minx = 1e9, maxx = -1e9, miny = 1e9, maxy = -1e9, oz = 0;
    OVAL.forEach(i => { const [x, y, z] = g(i); ox += x; oy += y; oz += z; minx = Math.min(minx, x); maxx = Math.max(maxx, x); miny = Math.min(miny, y); maxy = Math.max(maxy, y); });
    ox /= OVAL.length; oy /= OVAL.length; oz /= OVAL.length;
    const ea = (maxx - minx) / 2 * 1.18, eb = (maxy - miny) / 2 * 1.22, ed = ea * 0.95, ecy = oy + (maxy - miny) * 0.08;
    const isFace = new Uint8Array(nv);
    for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
      const k = j * (cols + 1) + i, [x, y] = toW(i * gx, j * gy, cz);
      bp[k * 3] = x; bp[k * 3 + 1] = y; buv[k * 2] = i / cols; buv[k * 2 + 1] = 1 - j / rows;
      if (!Number.isNaN(bz[k])) { isFace[k] = 1; continue; }
      const r = 1 - ((x - ox) / ea) ** 2 - ((y - ecy) / eb) ** 2;
      bz[k] = oz - 0.22 + (r > 0 ? ed * Math.sqrt(r) * 0.55 : 0) - (y < this.chinY - 0.15 ? 0.08 : 0);
    }
    for (let it = 0; it < 14; it++) {
      const nz = bz.slice();
      for (let j = 1; j < rows; j++) for (let i = 1; i < cols; i++) { const k = j * (cols + 1) + i; if (isFace[k]) continue; nz[k] = (bz[k - 1] + bz[k + 1] + bz[k - cols - 1] + bz[k + cols + 1] + bz[k] * 2) / 6; }
      bz.set(nz);
    }
    for (let k = 0; k < nv; k++) bp[k * 3 + 2] = bz[k] - (isFace[k] ? 0.006 : 0);
    const bi = []; for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) { const a = j * (cols + 1) + i, b = a + 1, c = a + cols + 1, d = c + 1; bi.push(a, c, b, b, c, d); }
    const bg = new THREE.BufferGeometry(); bg.setAttribute('position', new THREE.BufferAttribute(bp, 3)); bg.setAttribute('uv', new THREE.BufferAttribute(buv, 2)); bg.setAttribute('fade', new THREE.BufferAttribute(new Float32Array(nv).fill(1), 1)); bg.setIndex(bi); bg.computeVertexNormals();
    const bust = new THREE.Mesh(bg, mat()); bust.renderOrder = 0;
    this.B0 = bp.slice();

    this.face = face; this.cav = cav; this.bust = bust;
    this.head = new THREE.Group(); this.head.add(bust, cav, face); this.scene.add(this.head);
    this.pivot = new THREE.Vector3(0, this.chinY + 0.08, oz - 0.45);
    this.view = { h: H * s * 0.9, w: W * s * 0.8, y: -(H / 2 - cy) * s * 0.9 + 0.12 };
    this.fit();
  }

  synth(k) {
    const N3 = this.N3, d = new Float32Array(N * 3), g = i => [N3[i * 3], N3[i * 3 + 1], N3[i * 3 + 2]];
    if (k === 'blink') LID.up.forEach((u, i) => { const U = g(u), Lo = g(LID.lo[i]), C = g(LID.cr[i]); for (let a = 0; a < 3; a++) { d[u * 3 + a] = (Lo[a] - U[a]) * 0.96; d[LID.cr[i] * 3 + a] = (Lo[a] - U[a]) * 0.4; } });
    if (k === 'open') { const ang = 0.22, py = this.noseY + 0.05, pz = -0.5; for (let i = 0; i < N; i++) { const [x, y, z] = g(i); if (y > this.lipY + 0.004) continue; const w = sm(this.lipY + 0.004, this.lipY - 0.04, y) * sm(0.62, 0.32, Math.abs(x)); const dy = y - py, dz = z - pz; d[i * 3 + 1] = (dy * Math.cos(ang) - dz * Math.sin(ang) - dy) * w; d[i * 3 + 2] = (dy * Math.sin(ang) + dz * Math.cos(ang) - dz) * w; } }
    if (k === 'round' || k === 'wide' || k === 'smile') { const sgn = k === 'round' ? -1 : 1; for (let i = 0; i < N; i++) { const [x, y] = g(i); const near = sm(0.2, 0.05, Math.hypot(Math.abs(x) - 0.2, y - this.lipY)); if (!near) continue; d[i * 3] = Math.sign(x) * sgn * (k === 'round' ? 0.05 : 0.035) * near; d[i * 3 + 1] = (k === 'smile' ? 0.03 : k === 'wide' ? 0.008 : 0) * near; d[i * 3 + 2] = (k === 'round' ? 0.03 : 0) * near; } }
    if (k === 'brows') for (let i = 0; i < N; i++) { const [, y] = g(i); d[i * 3 + 1] = 0.035 * sm(this.eyeY + 0.02, this.eyeY + 0.12, y) * sm(this.eyeY + 0.45, this.eyeY + 0.25, y); }
    return d;
  }
  cleanBlink(d) { // never let the closing lid pass the lower lid
    const N3 = this.N3; LID.up.forEach((u, i) => { const lo = LID.lo[i]; const yU = N3[u * 3 + 1] + d[u * 3 + 1], yL = N3[lo * 3 + 1] + d[lo * 3 + 1]; if (yU < yL) d[u * 3 + 1] += yL - yU; }); return d;
  }

  /* ---------- speech-driven animation ---------- */
  startSpeech(text, cps) { this.sp = { text: text || '', start: performance.now(), cps: cps || 14 }; }
  syncChar(i) { if (this.sp) { this.sp.start = performance.now() - i / this.sp.cps * 1000; this.nod = Math.min(1, this.nod + 0.35); } }
  endSpeech() { this.sp = null; }
  viseme(ch) {
    if (!ch) return [0.04, 0, 0];
    ch = ch.toLowerCase();
    if ('aá'.includes(ch)) return [0.78, 0, 0.1];
    if ('o'.includes(ch)) return [0.5, 0.75, 0];
    if ('uw'.includes(ch)) return [0.2, 0.95, 0];
    if ('eé'.includes(ch)) return [0.42, 0, 0.55];
    if ('iy'.includes(ch)) return [0.3, 0, 0.7];
    if ('mbp'.includes(ch)) return [0, 0, 0];
    if ('fv'.includes(ch)) return [0.08, 0, 0.25];
    if (/[a-z0-9]/.test(ch)) return [0.26, 0, 0.15];
    return [0.04, 0, 0];
  }
  loop(now) {
    this.raf = requestAnimationFrame(this.loop);
    try { this.step(now); } catch (e) { if (!this.errShown) { this.errShown = true; console.error(e); this.onError?.(e); } }
  }
  step(now) {
    const dt = Math.min(0.05, (now - this.last) / 1000); this.last = now; const t = now / 1000; this.uni.time.value = t;
    const S = this.state, w = this.w;
    let tg = [0, 0, 0];
    if (S.speaking && this.levelFn) {
      // lip-sync from the real audio: loudness opens the jaw, the text gives the lip shape
      const lv = this.levelFn(), o = Math.min(1, Math.max(0, (lv - 0.012) * 7.5));
      let shape = [0, 0, 0];
      if (this.sp) { const f = (now - this.sp.start) * this.sp.cps / 1000, i = Math.floor(f); shape = this.viseme(this.sp.text[i]); }
      tg = [o * 0.9, o > 0.05 ? shape[1] * 0.8 : 0, o > 0.05 ? shape[2] * 0.7 : 0];
      if (o > 0.25) this.nod = Math.min(1, this.nod + dt * 0.8);
    } else if (S.speaking && this.sp) {
      const sp = this.sp, f = (now - sp.start) * sp.cps / 1000, i = Math.floor(f);
      if (i >= 0 && i < sp.text.length + 2) { const a = this.viseme(sp.text[i]), b = this.viseme(sp.text[i + 1]), fr = f - i; tg = a.map((v, k) => v * (1 - fr * 0.5) + b[k] * fr * 0.5); }
    }
    const ap = (k, v, rUp, rDn) => { const r = v > w[k] ? rUp : rDn; w[k] += (v - w[k]) * (1 - Math.exp(-dt * r)); };
    ap('open', tg[0], 22, 16); ap('round', tg[1], 14, 10); ap('wide', tg[2], 14, 10);
    if (now > this.nextBlink) { this.blinkAt = now; this.nextBlink = now + 2400 + Math.random() * 3600; if (Math.random() < 0.18) this.nextBlink = now + 320; }
    const bt = (now - this.blinkAt) / 75; w.blink = bt < 0 || bt > 3 ? 0 : bt < 1 ? bt : bt < 1.4 ? 1 : 1 - (bt - 1.4) / 1.6;
    const smileT = S.listening ? 0.22 : S.speaking ? 0.14 + this.mood * 0.3 : 0.08 + this.mood * 0.3;
    ap('smile', smileT, 3, 2);
    ap('brows', S.thinking ? 0.45 : S.speaking ? 0.12 * Math.max(0, Math.sin(t * 2.2)) + this.nod * 0.25 : 0, 4, 3);
    this.nod *= Math.exp(-dt * 3);

    let yaw = 0.11 * Math.sin(t * 0.37) + 0.045 * Math.sin(t * 0.93 + 1), pitch = 0.04 * Math.sin(t * 0.51) + 0.015 * Math.sin(t * 1.3), roll = 0.035 * Math.sin(t * 0.29 + 2);
    if (S.speaking) { yaw += 0.06 * Math.sin(t * 1.7) + 0.03 * Math.sin(t * 3.1); pitch += 0.09 * this.nod + 0.03 * Math.sin(t * 2.6); roll += 0.025 * Math.sin(t * 1.1); }
    if (S.listening) { roll += 0.06; pitch += 0.035 * Math.max(0, Math.sin(t * 2.2)); }
    if (S.thinking) { pitch -= 0.08; roll -= 0.05; yaw += 0.09; }
    this.hp ??= { yaw, pitch, roll }; for (const k of ['yaw', 'pitch', 'roll']) this.hp[k] += ({ yaw, pitch, roll }[k] - this.hp[k]) * (1 - Math.exp(-dt * 3));

    if (this.head) this.pose(t); else this.posePlaceholder(t);
    this.renderer.render(this.scene, this.camera);
  }
  rotFn(t) {
    const { yaw, pitch, roll } = this.hp, e = new THREE.Euler(pitch, yaw, roll, 'YXZ'), q = new THREE.Quaternion().setFromEuler(e), v = new THREE.Vector3(), P = this.pivot;
    const breathe = 0.004 * Math.sin(t * 1.4);
    const lo = this.chinY - 0.35, hi = this.chinY + 0.04;
    return (x, y, z, out, o) => {
      const k = sm(lo, hi, y); v.set(x - P.x, y - P.y, z - P.z).applyQuaternion(q);
      out[o] = x + (v.x + P.x - x) * k; out[o + 1] = y + (v.y + P.y - y) * k + breathe * (0.5 + 0.5 * k); out[o + 2] = z + (v.z + P.z - z) * k;
    };
  }
  pose(t) {
    const R = this.rotFn(t), N3 = this.N3, D = this.D, w = this.w;
    const fp = this.face.geometry.attributes.position, fa = fp.array, wts = [['open', w.open], ['round', w.round], ['wide', w.wide], ['smile', w.smile], ['blink', w.blink], ['brows', w.brows]].filter(x => x[1] > 0.002);
    for (let i = 0; i < N; i++) {
      let x = N3[i * 3], y = N3[i * 3 + 1], z = N3[i * 3 + 2]; const y0 = y;
      for (const [k, v] of wts) { const d = D[k]; x += d[i * 3] * v; y += d[i * 3 + 1] * v; z += d[i * 3 + 2] * v; }
      R(x, y0 + (y - y0), z, fa, i * 3);
    }
    fp.needsUpdate = true; this.face.geometry.computeVertexNormals();
    const bp = this.bust.geometry.attributes.position, ba = bp.array, B = this.B0;
    for (let i = 0; i < ba.length; i += 3) R(B[i], B[i + 1], B[i + 2], ba, i);
    bp.needsUpdate = true;
    const cp = this.cav.geometry.attributes.position, ca = cp.array; let mx = 0, my = 0, mz = 0;
    INNER_LIP.forEach((idx, j) => { ca[j * 3] = fa[idx * 3]; ca[j * 3 + 1] = fa[idx * 3 + 1]; ca[j * 3 + 2] = fa[idx * 3 + 2] - 0.01; mx += ca[j * 3]; my += ca[j * 3 + 1]; mz += ca[j * 3 + 2]; });
    const n = INNER_LIP.length; ca[n * 3] = mx / n; ca[n * 3 + 1] = my / n; ca[n * 3 + 2] = mz / n - 0.02; cp.needsUpdate = true;
    this.cav.material.uniforms.top.value = fa[13 * 3 + 1]; this.cav.material.uniforms.bot.value = fa[14 * 3 + 1]; { const gap = Math.hypot(fa[13 * 3 + 1] - fa[14 * 3 + 1], fa[13 * 3 + 2] - fa[14 * 3 + 2]); this.cav.material.uniforms.alpha.value = Math.min(1, Math.max(0, (gap - this.gap0 - 0.004) / 0.035)); }
  }
  posePlaceholder(t) {
    const { yaw, pitch, roll } = this.hp; this.ph.rotation.set(pitch, yaw * 2 + Math.sin(t * 0.3) * 0.3, roll);
    this.phEyes.forEach(e => e.scale.y = Math.max(0.05, 1 - this.w.blink));
    this.phMouth.scale.set(1 - this.w.round * 0.4 + this.w.wide * 0.3, 0.25 + this.w.open * 2.2 + this.w.round * 0.6, 1);
  }
}
