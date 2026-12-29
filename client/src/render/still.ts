import type * as THREE from "three";

/**
 * Places something that never moves once and for all. Otherwise three.js works out where each of its parts is on every
 * frame, also of those with `matrixAutoUpdate` off, because the scene above them updates itself and passes that on.
 * What is inside may still be hidden, shown and refilled.
 */
export function keepStill(root: THREE.Object3D): void { root.updateMatrixWorld(true); root.updateMatrixWorld = () => {}; }
