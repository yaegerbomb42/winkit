import * as THREE from "three";
import { dress } from "./shade.ts";

/** One material for every made thing: guns, tools, machines, doors. What each face is made of travels with its points. */
const VP = /* glsl */ `attribute vec2 uv1, uv2; attribute vec3 color; varying vec3 vCol; varying vec4 vWk; varying vec2 vWm; varying vec3 vWp, vWn;`, V = /* glsl */ `vWk = vec4( uv, uv1 ); vWm = uv2; vWp = position; vWn = normal; vCol = color;`;
const P = /* glsl */ `varying vec4 vWk; varying vec2 vWm; varying vec3 vWp, vWn, vCol; uniform float wkSize;
float wkH( vec3 p ) { p = fract( p * .3183099 + .1 ); p *= 17.; return fract( p.x * p.y * p.z * ( p.x + p.y + p.z ) ); }
float wkN( vec3 x ) { vec3 i = floor( x ), f = fract( x ); f = f * f * ( 3. - 2. * f ); return mix( mix( mix( wkH( i ), wkH( i + vec3( 1, 0, 0 ) ), f.x ), mix( wkH( i + vec3( 0, 1, 0 ) ), wkH( i + vec3( 1, 1, 0 ) ), f.x ), f.y ), mix( mix( wkH( i + vec3( 0, 0, 1 ) ), wkH( i + vec3( 1, 0, 1 ) ), f.x ), mix( wkH( i + vec3( 0, 1, 1 ) ), wkH( i + vec3( 1, 1, 1 ) ), f.x ), f.y ), f.z ); }
float wkGrain, wkWorn, wkKind;`;
const C = /* glsl */ `{ vec3 p = vWp * wkSize; wkKind = floor( vWm.x * 8. + .5 ); float far = clamp( length( vViewPosition ) * 1.4 / wkSize * 90. - .4, 0., 1. ), a = wkN( p * 38. ), b = wkN( p * 160. ), c = wkN( p * vec3( 900., 60., 900. ) ); wkGrain = mix( b, .5, far );
	float worn = smoothstep( .42, 1.05, vWk.x * ( .5 + .8 * a ) + ( b - .5 ) * .3 ); wkWorn = wkKind < .5 ? worn : worn * .25; vec3 k = vCol.rgb;
	if ( wkKind < .5 ) { float scr = smoothstep( .80, .97, wkN( p * vec3( 60., 420., 12. ) + a * 3. ) ) * smoothstep( .45, .8, a ) * ( 1. - far ); wkWorn = max( wkWorn, scr * .55 ); k *= .86 + .28 * vWm.y; vec3 bare = vWk.w > .5 ? vec3( .42, .41, .39 ) : vec3( .30, .285, .26 ); k = mix( k, bare, wkWorn * ( vWk.w > .5 ? .5 : .75 ) ); }
	else if ( wkKind < 2.5 ) { k *= .85 + .3 * wkGrain; k += vec3( .035, .033, .03 ) * smoothstep( .5, .9, a ) * vWk.y * .5; k = mix( k, k * 2.1 + .01, wkWorn ); }
	else if ( wkKind < 3.5 ) { float ring = sin( ( vWp.y * wkSize * 210. + wkN( p * vec3( 26., 26., 4. ) ) * 9. ) ) * .5 + .5; k *= mix( .62, 1.18, ring * .55 + c * .45 ); k = mix( k, k * 1.35, wkWorn ); }
	else if ( wkKind < 4.5 ) { k *= .7 + .6 * wkN( p * 420. ); k *= .9 + .25 * a; }
	k *= mix( .62, 1., smoothstep( .1, .9, vWk.y ) ); k = mix( k, vec3( .085, .075, .06 ), ( 1. - smoothstep( .25, .8, vWk.y ) ) * .35 * ( wkKind < 4.5 ? 1. : 0. ) ); diffuseColor.rgb = k; }`;
const R = /* glsl */ `roughnessFactor = vWk.z; metalnessFactor = vWk.w; if ( wkKind < .5 ) { roughnessFactor = clamp( roughnessFactor + ( wkGrain - .5 ) * .16 + ( 1. - vWk.y ) * .2, .12, 1. ); roughnessFactor = mix( roughnessFactor, .34, wkWorn * .8 ); metalnessFactor = mix( metalnessFactor, 1., wkWorn * .9 ); } else if ( wkKind < 3.5 ) roughnessFactor = clamp( roughnessFactor + ( wkGrain - .5 ) * .22 - wkWorn * .25, .2, 1. ); roughnessFactor = mix( roughnessFactor, roughnessFactor * .55, fwWet * .6 * smoothstep( .3, .8, vWk.y ) * wkOut );`;
const N = /* glsl */ `if ( wkKind > .5 && wkKind < 4.5 ) { vec3 q = vWp * wkSize * ( wkKind < 1.5 ? 620. : 380. ); float s = length( vViewPosition ) / wkSize; float f = ( wkKind < 1.5 ? .22 : .3 ) * clamp( 1.2 - s * 90., 0., 1. ); if ( f > .01 ) { float h = wkN( q ); vec3 g = vec3( wkN( q + vec3( .6, 0, 0 ) ), wkN( q + vec3( 0, .6, 0 ) ), wkN( q + vec3( 0, 0, .6 ) ) ) - h; normal = normalize( normal - normalMatrix2( g ) * f ); } }`;
const E = /* glsl */ `{ float o = mix( .25, 1., vWk.y ); reflectedLight.indirectDiffuse *= o; reflectedLight.indirectSpecular *= o * o; outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + reflectedLight.directSpecular + reflectedLight.indirectSpecular + totalEmissiveRadiance; if ( wkKind > 5.5 && wkKind < 6.5 ) outgoingLight += vCol.rgb * wkLamp; }`;
/** `size` is how many of the thing's own units make a metre of gun-sized detail: 1 for what is held, less for machines. */
export function workMaterial(size = 1, o: { out?: number; lamp?: THREE.IUniform<number> } = {}): THREE.MeshStandardMaterial {
  return dress(new THREE.MeshStandardMaterial({ color: 0xffffff }), { name: `work${size}`, uniforms: { wkSize: { value: size }, wkOut: { value: o.out ?? 1 }, wkLamp: o.lamp ?? { value: 0 } }, vertexPars: VP, vertex: V, pars: `${P}\nuniform float wkOut, wkLamp; uniform mat3 normalMatrix; vec3 normalMatrix2( vec3 g ) { return normalMatrix * g; }`, color: C, rough: R, normal: N, end: E });
}
export const clearMaterial = (): THREE.MeshStandardMaterial => dress(new THREE.MeshStandardMaterial({ color: 0x20383a, roughness: 0.04, transparent: true, opacity: 0.16, depthWrite: false }), { name: "clear" });
