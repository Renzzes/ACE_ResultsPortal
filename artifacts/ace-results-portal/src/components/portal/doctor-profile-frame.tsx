import { useId } from "react";

/**
 * The skewed rounded-rectangle portrait frame used on every doctor card.
 *
 * One `<path>` does the work twice: as the `clipPath` that masks the photograph and as the `stroke` that
 * draws the green border, so the border always traces the exact shape of the photo. A CSS skew would
 * distort the corner radii and a polygon clip cannot be stroked, so neither is used.
 */
const FRAME_VIEWBOX = "0 0 240 200";
const FRAME_PATH =
  "M53.4 43.3Q60 14 90 14L200 14Q230 14 223.4 43.3L196.6 160.7Q190 190 160 190L50 190Q20 190 26.6 160.7Z";

/** The path's own bounding box: the viewport the photograph is fitted into. */
const FRAME_BOX = { x: 20, y: 14, width: 210, height: 176 } as const;

/** Light green to soft mint — the background shape, and what shows in the empty state. */
const FILL_FROM = "#EAFBF1";
const FILL_TO = "#A9E9C6";
/** ACE green: the border and the plus icon's definition pass. */
const STROKE = "#159B50";
const STROKE_WIDTH = 3.5;
/**
 * The lifted edge, offset more sideways than downward so the sliver that peeks out from under the frame
 * sweeps along the bottom-right and up the right side. A near-vertical offset puts a band under the whole
 * card and reads as a drop shadow instead.
 */
const EDGE = "#0FBE2C";
const EDGE_OFFSET = "translate(7 5)";

/** Arm half-length and half-thickness, so the cross stays symmetric. */
function plusPath(cx: number, cy: number, arm: number, thickness: number) {
  const t = thickness;
  return [
    `M${cx - t} ${cy - arm}`,
    `H${cx + t}`,
    `V${cy - t}`,
    `H${cx + arm}`,
    `V${cy + t}`,
    `H${cx + t}`,
    `V${cy + arm}`,
    `H${cx - t}`,
    `V${cy + t}`,
    `H${cx - arm}`,
    `V${cy - t}`,
    `H${cx - t}`,
    "Z",
  ].join("");
}

/**
 * Tucked into the very top-right corner, the way the artwork has it. The corner apex sits near (226, 25)
 * and the slanted right boundary is around x=223 at this height, so a 13-unit arm keeps a visible gap from
 * both the border and the subject's face.
 */
const BADGE_PATH = plusPath(199, 45, 13, 4);

/** How far `objectPosition` may slide the photograph, in viewBox units. */
const POSITION_RANGE = 20;

function axisOffset(value: string | undefined, fallback: number) {
  if (!value) return fallback;
  const keyword = { left: 0, right: 1, top: 0, bottom: 1, center: 0.5 }[value.trim()];
  if (typeof keyword === "number") return keyword;
  const percent = Number.parseFloat(value);
  return Number.isFinite(percent) ? Math.min(1, Math.max(0, percent / 100)) : fallback;
}

/**
 * Turns a CSS-like `object-position` into the rectangle the photo is fitted into. Only a photo that is
 * actually being moved pays for the overscan, which is what makes room to slide without opening a gap of
 * gradient on the opposite edge.
 */
function placement(objectPosition?: string) {
  const [xs, ys] = (objectPosition ?? "").trim().split(/\s+/).filter(Boolean);
  const px = axisOffset(xs, 0.5);
  const py = axisOffset(ys ?? xs, 0.5);
  const over = px !== 0.5 || py !== 0.5 ? POSITION_RANGE : 0;
  return {
    x: FRAME_BOX.x - over * px,
    y: FRAME_BOX.y - over * py,
    width: FRAME_BOX.width + over,
    height: FRAME_BOX.height + over,
  };
}

/** Doctor with no photograph: the same frame and badge, a green figure instead of a picture. */
function DoctorSilhouette() {
  return (
    <g fill={EDGE} stroke={EDGE} strokeLinejoin="round" strokeLinecap="round">
      <ellipse cx="125" cy="74" rx="22" ry="25" />
      <path d="M78 192v-20c0-26 21-40 47-40s47 14 47 40v20" fill="none" strokeWidth="6" />
      <path d="M110 130l15 16 15-16" fill="none" strokeWidth="6" />
      <path d="M98 192v-18a12 12 0 0 1 24 0v18" fill="none" strokeWidth="5" />
      <circle cx="138" cy="182" r="6" />
    </g>
  );
}

export function DoctorProfileFrame({
  photo,
  name,
  objectPosition,
  className,
}: {
  photo: string | null | undefined;
  name: string;
  objectPosition?: string;
  className?: string;
}) {
  // Gradient and clip ids are referenced by url(#…), so every instance needs its own or a row of doctors
  // would all resolve to the first one defined on the page.
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const gradientId = `aceFrameGrad${uid}`;
  const clipId = `aceFrameClip${uid}`;
  const box = placement(objectPosition);

  return (
    <div className={`aspect-[6/5] ${className ?? "w-full"}`}>
      <svg
        viewBox={FRAME_VIEWBOX}
        className="h-full w-full overflow-visible"
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label={name}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={FILL_FROM} />
            <stop offset="100%" stopColor={FILL_TO} />
          </linearGradient>
          <clipPath id={clipId}>
            <path d={FRAME_PATH} />
          </clipPath>
        </defs>

        {/* 1. Background shape, sitting on the offset copy that forms the lifted edge. */}
        <path d={FRAME_PATH} fill={EDGE} transform={EDGE_OFFSET} />
        <path d={FRAME_PATH} fill={`url(#${gradientId})`} />

        {/* 2. The photograph, masked by the same path. Centred so the face sits mid-frame. */}
        <g clipPath={`url(#${clipId})`}>
          {photo ? (
            <image
              href={photo}
              x={box.x}
              y={box.y}
              width={box.width}
              height={box.height}
              preserveAspectRatio="xMidYMid slice"
            />
          ) : (
            <DoctorSilhouette />
          )}
        </g>

        {/* 3. Green outline on the same path, so it follows the masked shape exactly. */}
        <path
          d={FRAME_PATH}
          fill="none"
          stroke={STROKE}
          strokeWidth={STROKE_WIDTH}
          strokeLinejoin="round"
        />

        {/* 4. White medical plus, with a translucent green pass underneath so it reads over a photo. */}
        <path
          d={BADGE_PATH}
          fill="none"
          stroke={STROKE}
          strokeWidth="4.5"
          strokeLinejoin="round"
          opacity="0.4"
        />
        <path d={BADGE_PATH} fill="none" stroke="#FFFFFF" strokeWidth="3" strokeLinejoin="round" />
      </svg>
    </div>
  );
}
