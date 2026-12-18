// 16-bit PCM WAV encoder. Pure: Float32Array channels -> ArrayBuffer.
// No DOM access, safe to unit-test in Node.

/** Convert a float sample to int16 with hard clipping. */
export function floatToInt16(sample) {
  const s = Number(sample);
  if (!Number.isFinite(s)) return 0;
  const clamped = Math.min(1, Math.max(-1, s));
  // Standard asymmetric scaling: negatives use full -32768 range.
  return clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
}

function writeAscii(view, offset, str) {
  for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
}

/**
 * Encode channel data as a 16-bit PCM WAV file.
 * @param {{sampleRate:number, channelData:Array<Float32Array|number[]>}} opts
 * @returns {ArrayBuffer}
 */
export function encodeWAV({ sampleRate, channelData } = {}) {
  const channels = (channelData || []).map((c) => (c instanceof Float32Array ? c : Float32Array.from(c || [])));
  if (channels.length === 0) throw new Error("encodeWAV: at least one channel required");
  const sr = Math.round(Number(sampleRate) || 44100);
  if (!(sr > 0)) throw new Error("encodeWAV: invalid sampleRate");
  const numChannels = channels.length;
  const numFrames = channels[0].length;
  for (const c of channels) {
    if (c.length !== numFrames) throw new Error("encodeWAV: channel lengths must match");
  }
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numFrames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sr, true);
  view.setUint32(28, sr * blockAlign, true); // byte rate
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      view.setInt16(offset, floatToInt16(channels[ch][i]), true);
      offset += bytesPerSample;
    }
  }
  return buffer;
}

/** Mix (sum + soft-clip heads) a list of per-track stereo pairs into one stereo buffer. */
export function mixChannels(channelDataList, targetLength) {
  const list = channelDataList || [];
  if (list.length === 0) return [new Float32Array(targetLength || 0), new Float32Array(targetLength || 0)];
  const len = targetLength ?? list[0][0].length;
  const left = new Float32Array(len);
  const right = new Float32Array(len);
  for (const pair of list) {
    const l = pair[0]; const r = pair[1] || pair[0];
    const n = Math.min(len, l.length);
    for (let i = 0; i < n; i++) {
      left[i] += l[i];
      right[i] += r[i];
    }
  }
  // Gentle tanh soft clip only above 0.99 to avoid harsh digital clipping.
  for (let i = 0; i < len; i++) {
    if (left[i] > 0.99) left[i] = 0.99 + 0.01 * Math.tanh((left[i] - 0.99) * 10);
    if (left[i] < -0.99) left[i] = -0.99 - 0.01 * Math.tanh((-left[i] - 0.99) * 10);
    if (right[i] > 0.99) right[i] = 0.99 + 0.01 * Math.tanh((right[i] - 0.99) * 10);
    if (right[i] < -0.99) right[i] = -0.99 - 0.01 * Math.tanh((-right[i] - 0.99) * 10);
  }
  return [left, right];
}
