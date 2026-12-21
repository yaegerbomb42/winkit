export function Mark() {
  return (
    <svg viewBox="0 0 42 32" width="36" height="30" fill="none" aria-hidden>
      <path
        fill="currentColor"
        d="M0 4h9l5 15L20 4h7l-9 24h-8zm21 20 4-10 3 6 5-16h9L32 28h-8z"
      />
    </svg>
  );
}
export function Display() {
  return (
    <svg viewBox="0 0 420 165" className="art" fill="none" aria-hidden>
      <defs>
        <radialGradient id="halo">
          <stop stopColor="#7649ff" stopOpacity=".38" />
          <stop offset="1" stopColor="#602bff" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="side">
          <stop stopColor="#231851" />
          <stop offset=".47" stopColor="#5733b2" />
          <stop offset=".51" stopColor="#39267a" />
          <stop offset="1" stopColor="#171133" />
        </linearGradient>
        <linearGradient id="face" x2=".65" y2="1">
          <stop stopColor="#392965" />
          <stop offset=".5" stopColor="#6042bb" />
          <stop offset="1" stopColor="#966cff" />
        </linearGradient>
        <linearGradient id="wire">
          <stop stopColor="#8958ff" stopOpacity="0" />
          <stop offset="1" stopColor="#a381ff" />
        </linearGradient>
        <g id="plate">
          <path
            d="M-65 0v10q0 4 6 7l51 25q8 4 16 0l51-25q6-3 6-7V0"
            fill="url(#side)"
            stroke="#9163ff"
          />
          <path
            d="M-60 -5l52-25q8-4 16 0L60-5q11 5 0 10L8 31q-8 4-16 0L-60 5q-11-5 0-10Z"
            fill="#211942"
            stroke="#ac8aff"
          />
          <path d="M-52 0 0-25 52 0 0 26Z" stroke="#7657ca" />
        </g>
        <g id="lines" stroke="url(#wire)" strokeWidth=".85">
          <path d="M0 87h61l42-21h67M27 143l60-30h35l55-27M5 108h65l16-8h73M30 27l72 35h36l20 10M87 13l96 47M80 160l94-48M122 159l76-37M13 62h37l32 16h54l20 10" />
          <g fill="#aa86ff">
            <circle cx="87" cy="113" r="2" />
            <circle cx="102" cy="62" r="2" />
            <circle cx="137" cy="38" r="1.6" />
            <circle cx="70" cy="108" r="1.6" />
            <circle cx="123" cy="138" r="2" />
            <circle cx="50" cy="62" r="1.5" />
          </g>
        </g>
      </defs>
      <ellipse fill="url(#halo)" cx="210" cy="85" rx="183" ry="82" />
      <use href="#lines" />
      <use href="#lines" transform="translate(420) scale(-1 1)" />
      <g transform="translate(210 102)">
        <use href="#plate" opacity=".67" />
        <use href="#plate" y="-20" />
        <use href="#plate" y="-41" />
        <path
          d="M-60 -46l52-25q8-4 16 0L60-46q11 5 0 10L8-10q-8 4-16 0L-60-36q-11-5 0-10Z"
          fill="url(#face)"
          stroke="#c7b1ff"
          strokeWidth="1.5"
        />
        <g transform="matrix(1.2 .6 -1 .54 -11 -64)" color="white">
          <Mark />
        </g>
        {[0, 1, 2].map((i) => (
          <path
            key={i}
            d={`M36 ${-22 + i * 20}l12-6`}
            stroke="#dccaff"
            strokeWidth="2"
            strokeLinecap="round"
          />
        ))}
      </g>
    </svg>
  );
}
