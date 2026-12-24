import { PatientLayout } from "@/components/layout/patient-layout";
import { publicAsset } from "@/components/layout/auth-split-layout";
import { Award, Eye, Handshake, Heart, ShieldCheck, Target } from "lucide-react";

const CORE_VALUES = [
  { label: "Accountability", icon: ShieldCheck },
  { label: "Compassion", icon: Heart },
  { label: "Excellence", icon: Award },
  { label: "Integrity", icon: Handshake },
] as const;

export default function PortalAboutPage() {
  return (
    <PatientLayout title="ABOUT OUR HOSPITAL" chromeless>
      {/* Full-bleed facade band, same treatment as the dashboard welcome banner. */}
      <section className="relative -mx-3 -mt-5 overflow-hidden px-4 pb-12 pt-20 sm:-mx-6 sm:px-8 sm:pb-14 sm:pt-24 lg:px-12">
        <img
          src={publicAsset("PatientDashboard_BG.png")}
          alt=""
          aria-hidden
          className="pointer-events-none absolute inset-0 h-full w-full object-cover object-right"
        />
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#063D2B] via-[#063D2B]/85 to-[#063D2B]/10" />
        <div className="relative z-10">
          <h2 className="max-w-3xl text-[2rem] font-extrabold leading-[1.1] text-white sm:text-[2.6rem] lg:text-[3.1rem]">
            ACE Medical Center – Cebu
          </h2>
          <p className="mt-2.5 text-[1rem] font-semibold italic text-white/90 sm:text-[1.2rem] lg:text-[1.35rem]">
            Compassion. Expertise. A Healthier Cebu.
          </p>
        </div>
      </section>

      <div className="mt-3 px-1 sm:px-2 lg:px-3">
        <section className="rounded-2xl border border-[#E3EDE7] bg-white p-4 shadow-[0_10px_30px_rgb(21_61_43_/_0.08)] sm:p-6 lg:p-8">
          <div className="grid gap-5 lg:grid-cols-[minmax(0,38%)_minmax(0,1fr)] lg:items-center lg:gap-8">
            <img
              src={publicAsset("building.jpg")}
              alt="ACE Medical Center – Cebu building facade"
              className="aspect-[16/9] w-full rounded-xl border border-[#DFE9E4] object-cover"
            />
            <div className="min-w-0">
              <h3 className="text-[1.45rem] font-extrabold leading-tight text-[#0B5C3B] sm:text-[1.8rem] lg:text-[2.05rem]">
                About ACE Medical Center – Cebu
              </h3>
              <span className="mt-2.5 block h-[4px] w-40 rounded-full bg-[#C8102E] lg:w-52" aria-hidden />
              <div className="mt-4 space-y-3 text-[13.5px] leading-relaxed text-[#2A3B52] sm:text-[15px]">
                <p>
                  ALLIED CARE EXPERTS (ACE) MEDICAL CENTER-CEBU stands as a beacon of healthcare
                  excellence in the region.
                </p>
                <p>
                  Our eight-story, state-of-the-art tertiary hospital represents the culmination of
                  decades of medical expertise and a commitment to providing world-class healthcare
                  services.
                </p>
                <p>
                  As the first hospital in Cebu fully owned, built, and managed by doctors themselves,
                  we bring a unique perspective to healthcare delivery. Our facility combines advanced
                  medical technology with compassionate care, ensuring that every patient receives the
                  highest standard of treatment in a safe and welcoming environment.
                </p>
              </div>
            </div>
          </div>

          <div className="mt-6 grid gap-4 md:grid-cols-2 lg:gap-6">
            <div className="relative flex items-stretch gap-4 overflow-hidden rounded-2xl bg-[#E9F7EF] p-4 sm:p-5">
              <span className="absolute -right-10 -top-10 h-28 w-28 rounded-full bg-white/35" aria-hidden />
              <span className="relative flex h-14 w-14 flex-shrink-0 items-center justify-center rounded-2xl bg-[#0B5C3B] text-white">
                <Target className="h-7 w-7" strokeWidth={1.75} />
              </span>
              <span className="relative w-px flex-shrink-0 bg-[#0B5C3B]/20" aria-hidden />
              <div className="relative min-w-0">
                <h4 className="text-[1.15rem] font-extrabold uppercase tracking-wide text-[#0B5C3B]">
                  Mission
                </h4>
                <p className="mt-1.5 text-[13px] leading-relaxed text-[#2A3B52] sm:text-[14px]">
                  We commit to bring together outstanding specialists, competent professional staff and
                  advanced technologies to deliver a caring health service experience to everyone, that
                  is compassionate and safe, in an environment of Corporate governance, continuing
                  growth through research and training, and meaningful community involvement.
                </p>
              </div>
            </div>

            <div className="relative flex items-stretch gap-4 overflow-hidden rounded-2xl bg-[#FDEDF1] p-4 sm:p-5">
              <span className="absolute -right-10 -top-10 h-28 w-28 rounded-full bg-white/45" aria-hidden />
              <span className="relative flex h-14 w-14 flex-shrink-0 items-center justify-center rounded-2xl bg-[#C8102E] text-white">
                <Eye className="h-7 w-7" strokeWidth={1.75} />
              </span>
              <span className="relative w-px flex-shrink-0 bg-[#C8102E]/20" aria-hidden />
              <div className="relative min-w-0">
                <h4 className="text-[1.15rem] font-extrabold uppercase tracking-wide text-[#101D3A]">
                  Vision
                </h4>
                <p className="mt-1.5 text-[13px] leading-relaxed text-[#2A3B52] sm:text-[14px]">
                  We are recognized as a leading tertiary Healthcare Center in improving and providing
                  quality and cost effective health outcomes in Visayas and Mindanao with decade.
                </p>
              </div>
            </div>
          </div>

          <div className="mt-8 flex items-center justify-center gap-4 sm:gap-6">
            <span className="h-px w-12 bg-[#0B5C3B]/35 sm:w-24 lg:w-36" aria-hidden />
            <h3 className="text-center text-[1.15rem] font-extrabold uppercase tracking-[0.06em] text-[#0B5C3B] sm:text-[1.5rem]">
              Our Core Values
            </h3>
            <span className="h-px w-12 bg-[#0B5C3B]/35 sm:w-24 lg:w-36" aria-hidden />
          </div>

          <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-4">
            {CORE_VALUES.map((value) => {
              const Icon = value.icon;
              return (
                <div
                  key={value.label}
                  className="flex items-center justify-center gap-3 rounded-2xl bg-[#E9F7EF] px-4 py-5 sm:gap-4 sm:py-6"
                >
                  <Icon className="h-8 w-8 flex-shrink-0 text-[#0B5C3B]" strokeWidth={1.6} />
                  <p className="text-[1.05rem] font-extrabold text-[#0B5C3B] sm:text-[1.2rem]">
                    {value.label}
                  </p>
                </div>
              );
            })}
          </div>
        </section>
      </div>

      {/* Brand artwork footer band, bled past <main>'s padding so it spans the page edge to edge like
          the header image. The artwork's top edge is a concave curve and its bottom corners are rounded,
          so the canvas is transparent there; the block behind it carries the same dark green the band
          fades into, otherwise the page shows through as white wedges. */}
      <section
        className="relative -mx-3 -mb-5 -mt-2 overflow-hidden sm:-mx-6 sm:-mt-3"
        style={{ background: "linear-gradient(180deg, #03402A 0%, #012C19 100%)" }}
      >
        <img
          src={publicAsset("FooterImage.png")}
          alt=""
          aria-hidden
          className="pointer-events-none block h-auto w-full"
        />
      </section>
    </PatientLayout>
  );
}
