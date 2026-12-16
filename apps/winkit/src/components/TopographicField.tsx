"use client";

import { ChevronDown, ChevronUp, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import styles from "./TopographicField.module.css";
import { useRuntimePlan } from "@/lib/agent";
import { PLANE_ANCHORS, attributesToPlane, describePlaneRegion, planeToSliderValues, type PlanePoint } from "@/lib/attributePlane";
import { formatErrorForLog } from "@/lib/errorInfo";

const ATTRS = [
  "Quality",
  "Throughput",
  "Speed",
  "Effort",
  "Creativity",
  "Rigor",
  "Conciseness",
  "Autonomy",
  "Tool Depth",
  "Determinism",
  "Context Breadth",
  "Verification",
] as const;

type AttrName = (typeof ATTRS)[number];

interface Preset {
  id: string;
  label: string;
  values: readonly number[];
}

const PRESETS: readonly Preset[] = PLANE_ANCHORS.map((a) => ({ id: a.id, label: a.label, values: a.values }));

function buildConfig(values: number[], region: string) {
  const attrs: Record<string, number> = {};
  ATTRS.forEach((name, i) => {
    attrs[name] = Math.round(values[i]);
  });
  return {
    region,
    presetId: region === "Custom" ? "custom" : region.toLowerCase(),
    values: Float32Array.from(values),
    attrs,
  };
}

declare global {
  interface Window {
    getAgentConfig?: () => ReturnType<typeof buildConfig>;
  }
}

/**
 * Intuitive Agent Profile & Attribute Selector placed above InputBar.
 * Supports one-click presets, quick behavior toggles, and per-attribute sliders.
 */
export function TopographicField() {
  const [presetId, setPresetId] = useState<string>("balanced");
  const [values, setValues] = useState<number[]>(() => [...PRESETS[0].values]);
  const [expanded, setExpanded] = useState(true);
  const [plane, setPlane] = useState<PlanePoint>(() => {
    const a = PLANE_ANCHORS[0];
    return { x: a.x, y: a.y };
  });
  const [dragging, setDragging] = useState(false);
  const planeRef = useRef<HTMLDivElement | null>(null);
  const planePos = useRef(plane);
  useEffect(() => {
    planePos.current = plane;
  }, [plane]);

  const activePreset = useMemo(() => PRESETS.find((p) => p.id === presetId), [presetId]);
  const { plan } = useRuntimePlan();
  const regionName = activePreset ? activePreset.label : "Custom";

  const emit = useCallback((nextValues: number[], nextRegion: string) => {
    const cfg = buildConfig(nextValues, nextRegion);
    window.getAgentConfig = () => cfg;
    window.dispatchEvent(new CustomEvent("agent-config-change", { detail: cfg }));
  }, []);

  useEffect(() => {
    emit(values, regionName);
  }, [emit, regionName, values]);

  useEffect(() => {
    return () => {
      delete window.getAgentConfig;
    };
  }, []);

  const selectPreset = (preset: Preset) => {
    setPresetId(preset.id);
    setValues([...preset.values]);
    const anchor = PLANE_ANCHORS.find((a) => a.id === preset.id);
    setPlane(anchor ? { x: anchor.x, y: anchor.y } : attributesToPlane(preset.values, planePos.current));
  };

  /** Manual slider edit: re-project the attributes onto the plane (least squares). */
  const setAttr = (index: number, val: number) => {
    setPresetId("custom");
    const next = [...values];
    next[index] = val;
    setValues(next);
    const inv = attributesToPlane(next, planePos.current);
    setPlane({ x: inv.x, y: inv.y });
  };

  /** Plane drag: the cursor position drives every attribute. */
  const movePlane = useCallback((p: PlanePoint) => {
    const clamped = { x: Math.min(1, Math.max(0, p.x)), y: Math.min(1, Math.max(0, p.y)) };
    setPlane(clamped);
    setValues(planeToSliderValues(clamped));
    const anchor = PLANE_ANCHORS.find((a) => Math.hypot(a.x - clamped.x, a.y - clamped.y) <= 0.02);
    setPresetId(anchor ? anchor.id : "custom");
  }, []);

  const pointFromEvent = (e: ReactPointerEvent<HTMLDivElement>): PlanePoint | null => {
    const el = planeRef.current;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    // Inset keeps the cursor fully visible inside the plane.
    const inset = 10;
    const x = (e.clientX - r.left - inset) / Math.max(1, r.width - inset * 2);
    const y = 1 - (e.clientY - r.top - inset) / Math.max(1, r.height - inset * 2);
    return { x, y };
  };

  const onPlanePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    const p = pointFromEvent(e);
    if (p) movePlane(p);
  };
  const onPlanePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    const p = pointFromEvent(e);
    if (p) movePlane(p);
  };
  const endDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    setDragging(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch (e) { console.warn("[b3:endDrag]", formatErrorForLog(e)); }
  };
  const onPlaneKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 0.1 : 0.02;
    const d: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    const m = d[e.key];
    if (!m) return;
    e.preventDefault();
    movePlane({ x: plane.x + m[0], y: plane.y + m[1] });
  };

  const toggleQuickAttr = (name: AttrName, high = 95, low = 55) => {
    const idx = ATTRS.indexOf(name);
    if (idx < 0) return;
    setAttr(idx, values[idx] >= 85 ? low : high);
  };

  const effort = values[ATTRS.indexOf("Effort")];
  const speed = values[ATTRS.indexOf("Speed")];
  const verification = values[ATTRS.indexOf("Verification")];
  const autonomy = values[ATTRS.indexOf("Autonomy")];
  const conciseness = values[ATTRS.indexOf("Conciseness")];

  const estSec = (0.4 + Math.pow(effort / 100, 2) * 18).toFixed(1);
  const tokens = Math.round(256 + Math.pow(effort / 100, 2) * 15800);
  const mode = effort > 75 ? "deep" : effort > 40 ? "balanced" : "instant";

  return (
    <section className={`glass ${styles.panel}`} aria-label="Agent configuration">
      <div className={styles.planeRow}>
        <div
          ref={planeRef}
          className={styles.plane}
          data-dragging={dragging}
          role="slider"
          tabIndex={0}
          aria-label="Attribute plane: left is deep and thorough, right is fast and direct, bottom is strict and precise, top is creative and exploratory"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(plane.x * 100)}
          aria-valuetext={`${describePlaneRegion(plane)} (x ${Math.round(plane.x * 100)}, y ${Math.round(plane.y * 100)})`}
          onPointerDown={onPlanePointerDown}
          onPointerMove={onPlanePointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onKeyDown={onPlaneKeyDown}
        >
          <div className={styles.planeGridLines} aria-hidden />
          <span className={`${styles.axisLabel} ${styles.axisTop}`}>Creative / Exploratory</span>
          <span className={`${styles.axisLabel} ${styles.axisBottom}`}>Strict / Precision</span>
          <span className={`${styles.axisLabel} ${styles.axisLeft}`}>Deep / Thorough</span>
          <span className={`${styles.axisLabel} ${styles.axisRight}`}>Fast / Direct</span>
          {PLANE_ANCHORS.map((a) => (
            <span
              key={a.id}
              className={styles.anchor}
              data-active={presetId === a.id}
              style={{ left: `calc(10px + (100% - 20px) * ${a.x})`, top: `calc(10px + (100% - 20px) * ${1 - a.y})` }}
              aria-hidden
            >
              <i />
              <em>{a.label}</em>
            </span>
          ))}
          <span
            className={styles.cursor}
            style={{ left: `calc(10px + (100% - 20px) * ${plane.x})`, top: `calc(10px + (100% - 20px) * ${1 - plane.y})` }}
            aria-hidden
          />
        </div>

        <div className={styles.preview} aria-label="Runtime effect preview">
          <div className={styles.previewTitle}>
            runtime effect <span>{describePlaneRegion(plane)}</span>
          </div>
          <dl className={styles.previewList}>
            <div>
              <dt>trajectory</dt>
              <dd>{plan.trajectory.summary}</dd>
            </div>
            <div>
              <dt>max turns</dt>
              <dd>{plan.limits.maxTurns}</dd>
            </div>
            <div>
              <dt>reasoning</dt>
              <dd>{plan.reasoning.enabled ? `${plan.reasoning.effort} · ${plan.reasoning.budgetTokens.toLocaleString("en-US")} tok` : "off"}</dd>
            </div>
            <div>
              <dt>temperature</dt>
              <dd>
                {plan.sampling.temperature.toFixed(2)}
                {plan.reasoning.enabled ? " (thinking on)" : ""}
              </dd>
            </div>
            <div>
              <dt>parallel tools</dt>
              <dd>{plan.limits.maxParallelToolCalls}</dd>
            </div>
            <div>
              <dt>approvals</dt>
              <dd>{plan.hitl.mode}</dd>
            </div>
            <div>
              <dt>context cap</dt>
              <dd>{Math.round(plan.memory.effectiveContextCap / 1000)}k</dd>
            </div>
          </dl>
          <p className={styles.previewHint}>Drag the cursor to set every attribute at once. Moving a slider moves the cursor.</p>
        </div>
      </div>

      <div className={styles.topRow}>
        <div className={styles.presets}>
          {PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              className={styles.presetBtn}
              data-active={presetId === p.id}
              onClick={() => selectPreset(p)}
            >
              {p.label}
            </button>
          ))}
          {presetId === "custom" && (
            <span className={styles.presetBtn} data-active="true">
              Custom
            </span>
          )}
        </div>

        <div className={styles.controlsRight}>
          <button
            type="button"
            className={styles.toggleBtn}
            data-on={verification >= 85}
            onClick={() => toggleQuickAttr("Verification", 95, 55)}
            title="Toggle strict verification"
          >
            Strict Verify
          </button>
          <button
            type="button"
            className={styles.toggleBtn}
            data-on={autonomy >= 85}
            onClick={() => toggleQuickAttr("Autonomy", 95, 50)}
            title="Toggle high autonomy"
          >
            Auto-Drive
          </button>
          <button
            type="button"
            className={styles.toggleBtn}
            data-on={conciseness >= 80}
            onClick={() => toggleQuickAttr("Conciseness", 90, 45)}
            title="Toggle concise output"
          >
            Concise
          </button>
          <button
            type="button"
            className={styles.toggleBtn}
            onClick={() => selectPreset(PRESETS[0])}
            title="Reset to Balanced"
            aria-label="Reset attributes"
          >
            <RotateCcw size={12} />
          </button>
          <button
            type="button"
            className={styles.toggleBtn}
            onClick={() => setExpanded((e) => !e)}
            title={expanded ? "Collapse attribute sliders" : "Expand attribute sliders"}
            aria-label={expanded ? "Collapse attribute sliders" : "Expand attribute sliders"}
          >
            {expanded ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
          </button>
        </div>
      </div>

      <div className={styles.metaRow}>
        <div className={styles.metrics}>
          <div>
            profile <span>{regionName}</span>
          </div>
          <div>
            latency <span>~{estSec}s</span>
          </div>
          <div>
            budget <span>{tokens} tok</span>
          </div>
          <div>
            tps bias <span>{Math.round(speed)}%</span>
          </div>
        </div>
        <span className={styles.modeBadge}>{mode}</span>
      </div>

      <div className={styles.metaRow} aria-label="Compiled runtime plan" data-fingerprint={plan.fingerprint}>
        <div className={styles.metrics}>
          {plan.inspectorSummary.map((b) => (
            <div key={b.label}>
              {b.label} <span>{b.value}</span>
            </div>
          ))}
        </div>
        <span className={styles.modeBadge}>{plan.fingerprint}</span>
      </div>

      {expanded && (
        <div className={styles.grid}>
          {ATTRS.map((name, i) => {
            const v = Math.round(values[i]);
            const fillColor = effort > 75 ? "#ffc43d" : "#5eead4";
            return (
              <label key={name} className={styles.attrCard}>
                <div className={styles.attrHead}>
                  <span className={styles.attrName}>{name}</span>
                  <span className={styles.attrVal}>{v}</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={v}
                  onChange={(e) => setAttr(i, Number(e.target.value))}
                  className={styles.slider}
                  style={{
                    background: `linear-gradient(90deg, ${fillColor} ${v}%, rgba(255,255,255,0.12) ${v}%)`,
                  }}
                />
              </label>
            );
          })}
        </div>
      )}
    </section>
  );
}
