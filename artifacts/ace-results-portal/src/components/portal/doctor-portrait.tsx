import { useId } from "react";

/**
 * The angled portrait frame from the approved artwork: a rounded rectangle leaning right, drawn in a
 * 240 x 160 box. The path is the artwork's own, so the shape matches rather than approximating it with
 * a skew — a skew would distort the corner radii.
 */
const PORTRAIT_VIEWBOX = "0 0 240 160";
const PORTRAIT_PATH =
  "M56 20H198C216 20 228 34 224 52L200 130C196 144 182 152 166 152H28C10 152 -2 138 2 120L26 42C30 28 44 20 56 20Z";
const PORTRAIT_FILL_FROM = "#E6F8EE";
const PORTRAIT_FILL_TO = "#A8E7C4";
const PORTRAIT_STROKE = "#16A34A";
/**
 * The lifted bottom-right edge. Drawn as a copy of the frame offset down and to the right, underneath the
 * frame itself, so only the sliver outside the original shows: a band along the bottom and the right edge
 * that thickens at the corner where the two mitre. A y-only offset would read as a drop shadow under the
 * whole card, which is what the first version did.
 */
const PORTRAIT_EDGE = "#0FBE2C";
const PORTRAIT_EDGE_OFFSET = "translate(6 7)";
const PORTRAIT_ASPECT = "aspect-[3/2]";

/**
 * A plus outline, not a filled one: the artwork keeps it light so it reads over both a photo and the
 * gradient. Built from arm half-length and half-thickness so it stays a symmetric cross.
 */
function plusOutlinePath(cx: number, cy: number, arm: number, thickness: number) {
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
 * Kept well inside the top-right curve: at arm 20 the badge touched the border and was cut by the clip,
 * which is what made it read as a rendering error rather than a device.
 */
const PORTRAIT_BADGE_PATH = plusOutlinePath(186, 50, 19, 5.5);

/** Doctor with no photo: the same frame, filled with the gradient and a green figure. */
function PortraitSilhouette() {
  return (
    <g>
      <ellipse cx="112" cy="64" rx="20" ry="22" fill={PORTRAIT_EDGE} />
      <path
        d="M70 154v-16c0-22 19-34 42-34s42 12 42 34v16"
        fill="none"
        stroke={PORTRAIT_EDGE}
        strokeWidth="6"
        strokeLinejoin="round"
      />
      <path
        d="M98 106l14 15 14-15"
        fill="none"
        stroke={PORTRAIT_EDGE}
        strokeWidth="6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M88 154v-15a11 11 0 0 1 22 0v15"
        fill="none"
        stroke={PORTRAIT_EDGE}
        strokeWidth="5"
        strokeLinecap="round"
      />
      <circle cx="126" cy="146" r="6" fill={PORTRAIT_EDGE} />
    </g>
  );
}

export function DoctorPortrait({
  fullName,
  photoDataUrl,
}: {
  fullName: string;
  photoDataUrl: string | null;
}) {
  // One gradient and one clip per instance: the ids are referenced by url(#…), so they must be unique
  // on a page that shows a whole row of doctors.
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const gradientId = `aceDocGrad${uid}`;
  const clipId = `aceDocClip${uid}`;

  return (
    <div className={PORTRAIT_ASPECT}>
      <svg
        viewBox={PORTRAIT_VIEWBOX}
        className="h-full w-full"
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label={fullName}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={PORTRAIT_FILL_FROM} />
            <stop offset="100%" stopColor={PORTRAIT_FILL_TO} />
          </linearGradient>
          <clipPath id={clipId}>
            <path d={PORTRAIT_PATH} />
          </clipPath>
        </defs>

        {/* Drawn first and offset, so it only peeks out along the bottom-right — the artwork's lifted edge. */}
        <path d={PORTRAIT_PATH} fill={PORTRAIT_EDGE} transform={PORTRAIT_EDGE_OFFSET} />

        <g clipPath={`url(#${clipId})`}>
          <path d={PORTRAIT_PATH} fill={`url(#${gradientId})`} />
          {photoDataUrl ? (
            // Two placements, decided by the file the admin uploaded. A normal headshot is opaque and must
            // fill the frame, top-anchored so a landscape crop keeps the head instead of the chest. A
            // background-removed PNG is contained and bottom-anchored instead, which is what lets the
            // gradient show around the doctor the way the artwork does — and the upload pipeline only
            // emits PNG when the source really has transparent pixels.
            <image
              href={photoDataUrl}
              x="0"
              y="0"
              width="240"
              height="160"
              preserveAspectRatio={
                photoDataUrl.startsWith("data:image/png") ? "xMidYMax meet" : "xMidYMin slice"
              }
            />
          ) : (
            <PortraitSilhouette />
          )}
          <path
            d={PORTRAIT_BADGE_PATH}
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="4.5"
            strokeLinejoin="round"
            opacity="0.95"
          />
        </g>

        <path
          d={PORTRAIT_PATH}
          fill="none"
          stroke={PORTRAIT_STROKE}
          strokeWidth="5"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}
