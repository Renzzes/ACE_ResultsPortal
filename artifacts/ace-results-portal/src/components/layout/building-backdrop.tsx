import { publicAsset } from "@/components/layout/auth-split-layout";

/**
 * The hospital facade, faded into the bottom of a sidebar rail.
 *
 * Masked rather than overlaid with a gradient: a `transparent` colour stop interpolates toward
 * transparent black, which hazes the green rail. Masking removes the image itself instead.
 */
export function BuildingBackdrop({
  opacity = 0.55,
  height = "12rem",
}: {
  opacity?: number;
  height?: string;
}) {
  const fade = "linear-gradient(to top, black 22%, transparent 96%)";
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-x-0 bottom-0 z-0 overflow-hidden"
      style={{ height }}
    >
      <img
        src={publicAsset("building.jpg")}
        alt=""
        loading="lazy"
        decoding="async"
        className="h-full w-full object-cover object-bottom"
        style={{ opacity, WebkitMaskImage: fade, maskImage: fade }}
      />
    </div>
  );
}
