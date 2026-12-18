// Fully procedural sport-rally car: lofted body, glasshouse, spoiler,
// LED lights, 4 articulated wheels, and a complete cockpit interior with
// animated steering wheel + live CanvasTexture instrument cluster.
import * as THREE from 'three';

export interface CarMeshOptions {
  simple?: boolean; // skip the cockpit interior + live gauge cluster (remote cars)
  color?: number;   // body paint
}

export class CarMesh {
  group = new THREE.Group();
  wheels: THREE.Group[] = [];
  wheelSpin: THREE.Group[] = [];
  steerWheel!: THREE.Group;
  brakeMat!: THREE.MeshStandardMaterial;
  reverseMat!: THREE.MeshStandardMaterial;
  headMat!: THREE.MeshStandardMaterial;
  gaugeCanvas!: HTMLCanvasElement;
  gaugeTex!: THREE.CanvasTexture;
  private gaugeCtx!: CanvasRenderingContext2D;

  constructor(opts: CarMeshOptions = {}) { this.build(opts); }

  private build(opts: CarMeshOptions = {}) {
    const paint = new THREE.MeshStandardMaterial({ color: opts.color ?? 0xe8491d, roughness: 0.32, metalness: 0.55 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x14171b, roughness: 0.6, metalness: 0.3 });
    const glass = new THREE.MeshStandardMaterial({ color: 0x0d1622, roughness: 0.08, metalness: 0.9 });
    const chrome = new THREE.MeshStandardMaterial({ color: 0xd7dde3, roughness: 0.25, metalness: 0.85 });

    // --- Body: lower hull + hood + rear deck + glasshouse ---
    // The hull is a tub capped at the beltline so the cabin stays open and the
    // cockpit interior is visible through the windshield.
    const hull = new THREE.Shape();
    hull.moveTo(-2.22, 0.30); hull.quadraticCurveTo(-2.3, 0.42, -2.24, 0.62);
    hull.lineTo(-2.18, 0.80); hull.lineTo(2.14, 0.80); hull.lineTo(2.26, 0.74);
    hull.quadraticCurveTo(2.34, 0.56, 2.26, 0.34); hull.lineTo(2.1, 0.26);
    hull.lineTo(-2.0, 0.26); hull.quadraticCurveTo(-2.2, 0.26, -2.22, 0.30);
    const hullGeo = new THREE.ExtrudeGeometry(hull, { depth: 1.58, bevelEnabled: true, bevelThickness: 0.1, bevelSize: 0.08, bevelSegments: 3, steps: 1 });
    hullGeo.translate(0, 0, -0.79);
    hullGeo.rotateY(-Math.PI / 2); // nose points +Z
    const hullMesh = new THREE.Mesh(hullGeo, paint);
    hullMesh.castShadow = true;
    this.group.add(hullMesh);

    // hood with power bulge
    const hoodShape = new THREE.Shape();
    hoodShape.moveTo(0.5, 0.78); hoodShape.lineTo(2.28, 0.78); hoodShape.lineTo(2.22, 0.9);
    hoodShape.lineTo(1.1, 0.93); hoodShape.lineTo(0.5, 0.9); hoodShape.lineTo(0.5, 0.78);
    const hoodGeo = new THREE.ExtrudeGeometry(hoodShape, { depth: 1.46, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 0.05, bevelSegments: 2, steps: 1 });
    hoodGeo.translate(0, 0, -0.73); hoodGeo.rotateY(-Math.PI / 2);
    const hood = new THREE.Mesh(hoodGeo, paint); hood.castShadow = true; this.group.add(hood);
    const bulge = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.1, 1.05), paint);
    bulge.position.set(0, 0.94, 1.4); bulge.castShadow = true; this.group.add(bulge);

    // rear deck + diffuser + front splitter + side skirts
    const deck = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.14, 0.95), paint);
    deck.position.set(0, 0.85, -1.78); deck.castShadow = true; this.group.add(deck);
    const diff = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.18, 0.42), dark);
    diff.position.set(0, 0.3, -2.3); this.group.add(diff);
    const split = new THREE.Mesh(new THREE.BoxGeometry(1.72, 0.1, 0.4), dark);
    split.position.set(0, 0.26, 2.3); this.group.add(split);
    for (const sx of [-1, 1]) {
      const skirt = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.16, 2.4), dark);
      skirt.position.set(sx * 0.86, 0.28, 0); this.group.add(skirt);
    }
    // glasshouse (transparent) + roof + pillars
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.44, 0.5, 1.86), glass);
    cabin.position.set(0, 1.05, -0.38); this.group.add(cabin);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(1.38, 0.07, 1.3), paint);
    roof.position.set(0, 1.31, -0.5); roof.castShadow = true; this.group.add(roof);
    for (const sx of [-1, 1]) {
      const a = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.52, 0.09), paint);
      a.position.set(sx * 0.7, 1.05, 0.5); a.rotation.x = 0.3; this.group.add(a);
      const b = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.5, 0.1), paint);
      b.position.set(sx * 0.7, 1.05, -1.2); b.rotation.x = -0.22; this.group.add(b);
    }
    // rear spoiler
    const wing = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.06, 0.4), dark);
    wing.position.set(0, 1.1, -2.16); wing.rotation.x = -0.12; wing.castShadow = true; this.group.add(wing);
    for (const sx of [-1, 1]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.28, 0.28), dark);
      leg.position.set(sx * 0.66, 0.94, -2.16); this.group.add(leg);
    }
    // wing mirrors on stalks
    for (const sx of [-1, 1]) {
      const stalk = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.04, 0.04), dark);
      stalk.position.set(sx * 0.8, 0.9, 0.52); this.group.add(stalk);
      const mir = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.1, 0.07), paint);
      mir.position.set(sx * 0.9, 0.92, 0.52); this.group.add(mir);
    }
    // lights
    this.headMat = new THREE.MeshStandardMaterial({ color: 0x222222, emissive: 0xdfefff, emissiveIntensity: 0.4 });
    this.brakeMat = new THREE.MeshStandardMaterial({ color: 0x330000, emissive: 0xff2211, emissiveIntensity: 0.5 });
    this.reverseMat = new THREE.MeshStandardMaterial({ color: 0x222222, emissive: 0xffffff, emissiveIntensity: 0.2 });
    for (const sx of [-1, 1]) {
      const h = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.12, 0.08), this.headMat);
      h.position.set(sx * 0.52, 0.6, 2.28); this.group.add(h);
      const t = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.1, 0.07), this.brakeMat);
      t.position.set(sx * 0.52, 0.68, -2.3); this.group.add(t);
      const r = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.09, 0.06), this.reverseMat);
      r.position.set(sx * 0.16, 0.48, -2.3); this.group.add(r);
    }
    const grille = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.16, 0.06), dark);
    grille.position.set(0, 0.42, 2.3); this.group.add(grille);

    // --- Wheels ---
    const tireGeo = new THREE.CylinderGeometry(0.34, 0.34, 0.26, 20);
    tireGeo.rotateZ(Math.PI / 2);
    const rimGeo = new THREE.CylinderGeometry(0.245, 0.245, 0.275, 12);
    rimGeo.rotateZ(Math.PI / 2);
    const tireMat = new THREE.MeshStandardMaterial({ color: 0x151515, roughness: 0.95 });
    const rimMat = new THREE.MeshStandardMaterial({ color: 0xe8eef4, roughness: 0.22, metalness: 0.9 });
    const wheelPos: [number, number][] = [[-0.82, 1.5], [0.82, 1.5], [-0.82, -1.5], [0.82, -1.5]];
    for (const [wx, wz] of wheelPos) {
      const steer = new THREE.Group();
      steer.position.set(wx, 0.34, wz);
      const spin = new THREE.Group();
      const tire = new THREE.Mesh(tireGeo, tireMat); tire.castShadow = true;
      const rim = new THREE.Mesh(rimGeo, rimMat);
      spin.add(tire, rim);
      steer.add(spin);
      this.group.add(steer);
      this.wheels.push(steer); this.wheelSpin.push(spin);
    }

    // --- Cockpit interior (skipped for lightweight remote cars) ---
    if (!opts.simple) {
    const interior = new THREE.Group();
    const dashMat = new THREE.MeshStandardMaterial({ color: 0x1b1e24, roughness: 0.85 });
    const trimMat = new THREE.MeshStandardMaterial({ color: 0x2c313a, roughness: 0.7 });
    const seatMat = new THREE.MeshStandardMaterial({ color: 0x23262e, roughness: 0.95 });
    // dashboard
    const dash = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.28, 0.5), dashMat);
    dash.position.set(0, 0.76, 0.62); interior.add(dash);
    const dashTop = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.06, 0.55), trimMat);
    dashTop.position.set(0, 0.88, 0.6); interior.add(dashTop);
    // center console
    const console_ = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.3, 1.4), dashMat);
    console_.position.set(0, 0.55, -0.2); interior.add(console_);
    // gauge cluster (live canvas)
    this.gaugeCanvas = document.createElement('canvas'); this.gaugeCanvas.width = 512; this.gaugeCanvas.height = 256;
    this.gaugeCtx = this.gaugeCanvas.getContext('2d')!;
    this.gaugeTex = new THREE.CanvasTexture(this.gaugeCanvas);
    this.gaugeTex.colorSpace = THREE.SRGBColorSpace;
    const cluster = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.31), new THREE.MeshBasicMaterial({ map: this.gaugeTex }));
    cluster.position.set(-0.38, 0.80, 0.34); cluster.rotation.x = -0.35; cluster.rotation.y = 0.25;
    interior.add(cluster);
    // steering wheel (driver = left seat)
    this.steerWheel = new THREE.Group();
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.19, 0.025, 8, 24), dashMat);
    const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.04, 0.03), trimMat);
    const spoke2 = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.3, 0.03), trimMat);
    this.steerWheel.add(rim, spoke, spoke2);
    this.steerWheel.position.set(-0.38, 0.72, 0.30);
    this.steerWheel.rotation.x = -0.5;
    interior.add(this.steerWheel);
    // seats
    for (const sx of [-0.38, 0.38]) {
      const base = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.12, 0.55), seatMat);
      base.position.set(sx, 0.42, -0.55); interior.add(base);
      const back = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.6, 0.12), seatMat);
      back.position.set(sx, 0.72, -0.85); back.rotation.x = 0.18; interior.add(back);
    }
    // door cards / lower cabin sides (so the view left & right is enclosed)
    for (const sx of [-1, 1]) {
      const card = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.42, 1.9), trimMat);
      card.position.set(sx * 0.68, 0.62, -0.4); interior.add(card);
    }
    // A-pillars + windshield frame
    for (const sx of [-1, 1]) {
      const pil = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.75, 0.07), dashMat);
      pil.position.set(sx * 0.72, 1.05, 0.55); pil.rotation.x = 0.35; interior.add(pil);
    }
    // windshield (subtle transparent)
    const shield = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 0.62), new THREE.MeshStandardMaterial({ color: 0xaaccee, transparent: true, opacity: 0.14, roughness: 0.05, metalness: 0.4, side: THREE.DoubleSide }));
    shield.position.set(0, 1.06, 0.62); shield.rotation.x = -0.35; interior.add(shield);
    // side mirrors (interior framing)
    for (const sx of [-1, 1]) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 0.09), new THREE.MeshBasicMaterial({ color: 0x8fa8c8 }));
      m.position.set(sx * 0.78, 1.02, 0.5); m.rotation.y = sx * 0.5; interior.add(m);
    }
    this.group.add(interior);
    }
  }

  // Free every GPU resource this car owns (unique geometries + materials +
  // the gauge CanvasTexture). Safe to call once — the group is dropped after.
  dispose() {
    const seen = new Set<THREE.BufferGeometry | THREE.Material>();
    this.group.traverse(o => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      if (m.geometry && !seen.has(m.geometry)) { seen.add(m.geometry); m.geometry.dispose(); }
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) if (mat && !seen.has(mat)) { seen.add(mat); mat.dispose(); }
    });
    this.gaugeTex.dispose();
  }

  updateGauges(speedKmh: number, rpm: number, gear: number, boost: number) {
    if (!this.gaugeCtx) return;
    const g = this.gaugeCtx;
    g.fillStyle = '#05070a'; g.fillRect(0, 0, 512, 256);
    // speedo arc
    g.strokeStyle = '#2a3342'; g.lineWidth = 10;
    g.beginPath(); g.arc(150, 150, 105, Math.PI * 0.75, Math.PI * 2.25); g.stroke();
    const frac = Math.min(1, speedKmh / 280);
    g.strokeStyle = '#ffb02e'; g.lineWidth = 10;
    g.beginPath(); g.arc(150, 150, 105, Math.PI * 0.75, Math.PI * (0.75 + 1.5 * frac)); g.stroke();
    g.fillStyle = '#fff'; g.font = 'bold 64px monospace'; g.textAlign = 'center';
    g.fillText(String(Math.round(speedKmh)), 150, 165);
    g.font = '20px monospace'; g.fillStyle = '#8fa0b8'; g.fillText('km/h', 150, 195);
    // tach bar
    g.fillStyle = '#1a2230'; g.fillRect(300, 60, 190, 26);
    const rf = Math.min(1, rpm / 7500);
    g.fillStyle = rf > 0.85 ? '#ff4030' : '#37d67a'; g.fillRect(300, 60, 190 * rf, 26);
    g.fillStyle = '#8fa0b8'; g.font = '18px monospace'; g.textAlign = 'left';
    g.fillText('RPM ' + Math.round(rpm), 300, 115);
    // gear + boost
    g.fillStyle = '#ffb02e'; g.font = 'bold 52px monospace';
    g.fillText(gear <= 0 ? 'R' : 'D' + gear, 300, 175);
    g.fillStyle = '#1a2230'; g.fillRect(300, 195, 190, 16);
    g.fillStyle = '#4db2ff'; g.fillRect(300, 195, 190 * Math.min(1, boost), 16);
    g.fillStyle = '#8fa0b8'; g.font = '16px monospace'; g.fillText('BOOST', 300, 235);
    this.gaugeTex.needsUpdate = true;
  }
}
