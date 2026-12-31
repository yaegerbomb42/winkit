/*
 * The patterns of skins from crates, as one function for the shader of every kit mesh. Worked out from where a point lies on
 * its limb, so thousands of skins need no texture and no draw call of their own. The order is that of PATTERNS in shared/src/skins.ts.
 */

/** `skinDye` gives the colour, and in its alpha how much that part glows in a glowing finish. Metres; limbs hang down their own -Y. */
export const SKIN_DYE = /* glsl */ `
  float edge(float v){ float w = max(fwidth(v), 1e-4); return smoothstep(-w, w, v); }
  float kh2(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  /** Whether a point lies in a hexagonal cell's wall, and a number of its own for the cell. */
  vec2 hexCell(vec2 q){
    const vec2 s = vec2(1., 1.7320508); vec4 h = floor(vec4(q, q - vec2(.5, 1.)) / s.xyxy) + .5; vec4 f = vec4(q - h.xy * s, q - (h.zw + .5) * s);
    vec4 near = dot(f.xy, f.xy) < dot(f.zw, f.zw) ? vec4(f.xy, h.xy) : vec4(f.zw, h.zw + 9.); vec2 a = abs(near.xy);
    return vec2(.5 - max(dot(a, s * .5), a.x), kh2(near.zw));
  }
  vec4 skinDye(vec3 p, vec3 n, float onCloth, float fine){
    float k = skinHow.x - 3.5; if (!(k < 1. || (k > 3. && k < 4.) || (k > 16. && k < 17.))) p *= fine; // Those three are laid out along the whole limb
    vec3 m = abs(n); vec2 q = m.x > .7 ? p.zy : m.y > .7 ? p.xz : p.xy; float b = 0., c = 0.;
    if (k < 1.) { b = edge(.034 - abs(p.y + .13)); c = edge(.012 - abs(p.y + .13)); }                                             // Team kit: a band on every limb
    else if (k < 2.) { float s = fract(p.y * 8.5); b = edge(s - .5); c = edge(.1 - abs(s - .5)); }                                 // Hoops
    else if (k < 3.) { vec2 s = sin(q * 3.14159 * 15.); b = edge(s.x * s.y); }                                                     // Checks
    else if (k < 4.) { float s = clamp((.14 - p.y) / .5, 0., 1.); b = smoothstep(.1, .6, s); c = smoothstep(.62, 1., s); }         // Fade
    else if (k < 5.) { float s = fract((q.x + q.y) * 7.5); b = edge(s - .55); c = edge(.06 - abs(s - .3)); }                       // Sash
    else if (k < 6.) { vec2 g = q * 17.; g.x += step(1., mod(g.y, 2.)) * .5; float d = .33 - length(fract(g) - .5); b = edge(d); c = b * step(.62, kh2(floor(g))); } // Dots
    else if (k < 7.) { b = edge(kn(p * 13.) * .75 + kn(p * 31.) * .25 - .52); c = edge(kn(p * 15. + 9.) * .75 + kn(p * 37.) * .25 - .6); } // Blobs
    else if (k < 8.) { float s = fract(p.y * 9. + abs(fract(q.x * 9.) - .5) * 1.1); b = edge(s - .5); c = edge(.09 - abs(s - .26)); } // Zigzag
    else if (k < 9.) { vec2 s = fract(q * 9.), w = vec2(edge(s.x - .5), edge(s.y - .5)); b = (w.x + w.y) * .5; c = max(edge(.045 - abs(s.x - .25)), edge(.045 - abs(s.y - .25))); } // Tartan
    else if (k < 10.) { float h = kh2(floor(q * 30.) + .5); b = step(.45, h); c = step(.78, h); }                                  // Pixels
    else if (k < 11.) { float s = fract(p.y * 9. + sin(q.x * 38.) * .22); b = edge(s - .5); c = edge(.08 - abs(s - .5)); }         // Waves
    else if (k < 12.) { b = edge(kn(p * 24.) * .7 + kn(p * 70.) * .3 - .6); c = edge(kn(p * 27. + 21.) * .7 + kn(p * 80.) * .3 - .66); } // Splatter
    else if (k < 13.) { float s = abs(sin(p.y * 33. + kn(p * vec3(13., 7., 13.)) * 6.)), gone = kn(p * vec3(15., 11., 15.) + 5.); c = edge(.7 - gone * .75 - s); b = edge(.95 - gone * .75 - s); } // Tiger: broken stripes with a rim
    else if (k < 14.) {                                                                                                            // Leopard
      vec2 g = q * 15., i = floor(g); float d = 9.; for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 o = i + vec2(x, y); d = min(d, length(g - o - .2 - .6 * vec2(kh2(o), kh2(o + 41.)))); }
      float wob = d + (kn(p * 70.) - .5) * .3; b = edge(.42 - wob); c = edge(.2 - wob);
    }
    else if (k < 15.) { vec2 h = hexCell(q * 13.); b = edge(.075 - h.x); c = step(.72, h.y) * (1. - b); }                          // Honeycomb
    else if (k < 16.) {                                                                                                            // Scales
      vec2 g = q * vec2(12., 15.); float row = floor(g.y); vec2 f = vec2(fract(g.x + mod(row, 2.) * .5) - .5, fract(g.y)); float d = length(vec2(f.x, f.y - .95) * vec2(1., .72)); b = smoothstep(.12, .62, d); c = edge(d - .62);
    }
    else if (k < 17.) { float x = q.x * 34., drip = .07 * kh2(vec2(floor(x), 3.)) * (1. - pow(abs(fract(x) * 2. - 1.), 3.)), s = -.1 - drip - p.y; b = edge(s); c = edge(.01 - abs(s)); } // Dipped
    else { float v = abs(kn(p * 10. + kn(p * 23.) * 1.7) - .5), w = abs(kn(p * 13. + 31. + kn(p * 30.) * 1.4) - .5); b = smoothstep(.13, .02, v); c = smoothstep(.05, .015, w); } // Marble
    // The gear over the uniform takes the pattern one colour further, and calmer
    vec3 cloth = mix(mix(skinA, skinB, b), skinC, c), gear = mix(skinB, mix(mix(skinB, skinC, b), skinA, c), .45);
    float lit = clamp(max(b, c) + (1. - onCloth) * .35, 0., 1.); vec3 dye = mix(gear, cloth, onCloth);
    // Glowing: what is lit keeps its full colour, the rest goes dim so that the light shows
    float grey = dot(dye, vec3(.33)); dye = mix(dye, max(mix(vec3(grey), dye, 1.45), 0.) * mix(.42, .55, lit), skinFx.y);
    return vec4(dye, mix(.4, 1.1, lit));
  }`;

/** Mother-of-pearl: the colour runs through the rainbow towards the edges. Needs the finished normal. */
export const SKIN_PEARL = /* glsl */ `
  if (skinFx.x > .5 && skinHow.z > .5 && vSurf.z > .5) {
    float turned = 1. - abs(dot(normalize(vViewPosition), normal)); vec3 sheen = .55 + .45 * cos(6.28318 * (turned * 1.25 + vec3(0., .33, .67) + vObj.y * .8));
    diffuseColor.rgb = mix(diffuseColor.rgb, sheen * (.35 + .65 * dot(diffuseColor.rgb, vec3(.5))), .12 + .75 * smoothstep(.15, .8, turned));
  }`;
