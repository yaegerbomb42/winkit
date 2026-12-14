// Test-only: real three.js with a no-op WebGLRenderer so the app can boot
// without a GPU while exercising every other code path.
export * from '../../node_modules/three/build/three.module.js';
export class WebGLRenderer {
  constructor() {
    this.domElement = globalThis.__mkCanvas();
    this.shadowMap = { enabled: false, type: 0 };
    this.toneMapping = 0; this.toneMappingExposure = 1;
    this.capabilities = { isWebGL2: true, getMaxAnisotropy: () => 4, getMaxTextureSize: () => 4096 };
    this.info = { render: {}, memory: {} };
  }
  setPixelRatio() { } setSize() { } setClearColor() { } compile() { } dispose() { }
  render() { globalThis.__renders = (globalThis.__renders || 0) + 1; }
}
