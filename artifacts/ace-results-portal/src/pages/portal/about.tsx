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
    <PatientLayout title="ABOUT OUR HOSPITAL">
      <div className="mx-auto max-w-5xl space-y-4">
        <section className="relative overflow-hidden rounded-2xl border border-[#DFE9E4] shadow-[0_4px_16px_rgb(21_61_43_/_0.05)]">
          <img
            src={publicAsset("PatientDashboard_BG.png")}
            alt=""
            aria-hidden
            className="pointer-events-none absolute inset-0 h-full w-full object-cover object-right"
          />
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#063D2B]/95 via-[#063D2B]/70 to-transparent" />
          <div className="relative z-10 px-5 py-7 sm:px-8 sm:py-9">
            <p className="text-[11px] font-semibold uppercase tracking-[0.24em] text-white/80">
              About Our Hospital
            </p>
            <h2 className="mt-2 text-[1.6rem] font-extrabold leading-tight text-white sm:text-[2rem]">
              ACE Medical Center – Cebu
            </h2>
            <p className="mt-1.5 text-[14px] italic text-white/85">
              Compassion. Expertise. A Healthier Cebu.
            </p>
          </div>
        </section>

        <section className="rounded-2xl border border-[#DFE9E4] bg-white p-5 shadow-[0_4px_16px_rgb(21_61_43_/_0.05)] sm:p-7">
          <h3 className="text-[1.15rem] font-bold text-[#0B5C3B] sm:text-[1.3rem]">
            About ACE Medical Center – Cebu
          </h3>
          <span className="mt-2 block h-[3px] w-14 rounded-full bg-[#A20F2F]" aria-hidden />
          <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] lg:gap-7">
            <img
              src={publicAsset("building.jpg")}
              alt="ACE Medical Center – Cebu building facade"
              className="h-44 w-full rounded-xl border border-[#DFE9E4] object-cover lg:h-full"
            />
            <div className="space-y-3 text-[13.5px] leading-relaxed text-[#3C4C63]">
              <p>
                ALLIED CARE EXPERTS (ACE) MEDICAL CENTER-CEBU stands as a beacon of healthcare
                excellence in the region. Our eight-story, state-of-the-art tertiary hospital
                represents the culmination of decades of medical expertise and a commitment to
                providing world-class healthcare services.
              </p>
              <p>
                As the first hospital in Cebu fully owned, built, and managed by doctors themselves,
                we bring a unique perspective to healthcare delivery. Our facility combines advanced
                medical technology with compassionate care, ensuring that every patient receives the
                highest standard of treatment in a safe and welcoming environment.
              </p>
            </div>
          </div>
        </section>

        <div className="grid gap-4 sm:grid-cols-2">
          <section className="rounded-2xl border border-[#CBE7D8] bg-[#F1FAF5] p-5 shadow-[0_4px_16px_rgb(21_61_43_/_0.05)] sm:p-6">
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-[#E4F5EC] text-[#07864B]">
                <Target className="h-5 w-5" />
              </span>
              <h3 className="text-[1.05rem] font-bold uppercase tracking-wide text-[#0B5C3B]">
                Mission
              </h3>
            </div>
            <p className="mt-4 text-[13.5px] leading-relaxed text-[#3C4C63]">
              We commit to bring together outstanding specialists, competent professional staff and
              advanced technologies to deliver a caring health service experience to everyone, that
              is compassionate and safe, in an environment of Corporate governance, continuing growth
              through research and training, and meaningful community involvement.
            </p>
          </section>

          <section className="rounded-2xl border border-[#F3D9DE] bg-[#FDF4F6] p-5 shadow-[0_4px_16px_rgb(21_61_43_/_0.05)] sm:p-6">
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-[#FBE4E9] text-[#A20F2F]">
                <Eye className="h-5 w-5" />
              </span>
              <h3 className="text-[1.05rem] font-bold uppercase tracking-wide text-[#0B5C3B]">
                Vision
              </h3>
            </div>
            <p className="mt-4 text-[13.5px] leading-relaxed text-[#3C4C63]">
              We are recognized as a leading tertiary Healthcare Center in improving and providing
              quality and cost effective health outcomes in Visayas and Mindanao with decade.
            </p>
          </section>
        </div>

        <section className="rounded-2xl border border-[#DFE9E4] bg-white p-5 shadow-[0_4px_16px_rgb(21_61_43_/_0.05)] sm:p-7">
          <div className="flex items-center justify-center gap-3">
            <span className="h-px w-10 bg-[#CBE0D4]" aria-hidden />
            <h3 className="text-center text-[1.05rem] font-bold uppercase tracking-[0.12em] text-[#0B5C3B]">
              Our Core Values
            </h3>
            <span className="h-px w-10 bg-[#CBE0D4]" aria-hidden />
          </div>
          <div className="mt-6 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
            {CORE_VALUES.map((value) => {
              const Icon = value.icon;
              return (
                <div
                  key={value.label}
                  className="flex flex-col items-center rounded-2xl border border-[#DFE9E4] bg-[#F6F9F7] px-3 py-5 text-center"
                >
                  <span className="flex h-11 w-11 items-center justify-center rounded-full bg-white text-[#07864B] shadow-[0_2px_8px_rgb(21_61_43_/_0.08)]">
                    <Icon className="h-5 w-5" />
                  </span>
                  <p className="mt-3 text-[13px] font-bold text-[#0B5C3B]">{value.label}</p>
                </div>
              );
            })}
          </div>
        </section>

        <section className="relative overflow-hidden rounded-2xl bg-[#063D2B] px-5 py-6 text-white sm:px-7">
          <img
            src={publicAsset("ACE-MED-CEBU-LOGO.png")}
            alt=""
            aria-hidden
            className="pointer-events-none absolute -right-4 -bottom-6 h-28 w-auto object-contain opacity-25"
          />
          <div className="relative z-10 flex items-center gap-2.5">
            <span className="h-8 w-[3px] flex-shrink-0 rounded-full bg-[#A20F2F]" aria-hidden />
            <p className="text-[13px] font-semibold leading-snug">
              Compassion. Expertise.
              <br />
              A Healthier Cebu.
            </p>
          </div>
        </section>
      </div>
    </PatientLayout>
  );
}
