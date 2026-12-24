import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { PatientLayout } from "@/components/layout/patient-layout";
import { publicAsset } from "@/components/layout/auth-split-layout";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { fetchPortalFaqs, type FaqItem } from "@/lib/admin-api";
import { ChevronDown, MessagesSquare, Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

export default function PortalFaqsPage() {
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<FaqItem | null>(null);

  const faqsQuery = useQuery({
    queryKey: ["portal-faqs"],
    queryFn: fetchPortalFaqs,
    retry: false,
  });
  const faqs = faqsQuery.data?.data ?? [];

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return faqs;
    return faqs.filter(
      (faq) =>
        faq.question.toLowerCase().includes(q) || faq.answer.toLowerCase().includes(q),
    );
  }, [faqs, search]);

  return (
    <PatientLayout title="FAQs" chromeless>
      {/* Same full-bleed band as the dashboard welcome and the About page. */}
      <section className="relative -mx-3 -mt-5 overflow-hidden px-4 pb-12 pt-20 sm:-mx-6 sm:px-8 sm:pb-14 sm:pt-24 lg:px-12">
        <img
          src={publicAsset("PatientDashboard_BG.png")}
          alt=""
          aria-hidden
          className="pointer-events-none absolute inset-0 h-full w-full object-cover object-right"
        />
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#063D2B] via-[#063D2B]/85 to-[#063D2B]/10" />
        <div className="relative z-10 flex items-start gap-4">
          <span className="hidden h-14 w-14 flex-shrink-0 items-center justify-center rounded-2xl bg-white/15 text-white sm:flex">
            <MessagesSquare className="h-7 w-7" strokeWidth={1.75} />
          </span>
          <div className="min-w-0">
            <h2 className="text-[2rem] font-extrabold leading-[1.1] text-white sm:text-[2.6rem]">
              FAQs
            </h2>
            <p className="mt-2.5 max-w-2xl text-[0.95rem] font-medium leading-relaxed text-white/90 sm:text-[1.1rem]">
              Find answers to common questions about your account, results, appointments, and other
              hospital services.
            </p>
          </div>
        </div>
      </section>

      <div className="mt-3 px-1 sm:px-2 lg:px-3">
        <section className="rounded-2xl border border-[#E3EDE7] bg-white p-4 shadow-[0_10px_30px_rgb(21_61_43_/_0.08)] sm:p-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <h3 className="text-[1.05rem] font-bold text-[#101D3A]">
              Frequently asked questions
              {faqs.length > 0 ? (
                <span className="ml-2 inline-flex rounded-full bg-[#E4F5EC] px-2 py-0.5 text-[11px] font-semibold text-[#07864B]">
                  {faqs.length}
                </span>
              ) : null}
            </h3>
            <div className="relative w-full sm:max-w-xs">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#687A93]" />
              <Input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search questions…"
                aria-label="Search frequently asked questions"
                className="border-[#DFE9E4] pl-9"
              />
            </div>
          </div>

          {faqsQuery.isLoading ? (
            <div className="mt-5 space-y-2">
              {[0, 1, 2, 3].map((row) => (
                <div key={row} className="h-12 animate-pulse rounded-xl bg-[#E4F5EC]" />
              ))}
            </div>
          ) : faqs.length === 0 ? (
            <div className="mt-6 rounded-2xl border border-dashed border-[#DFE9E4] bg-[#F6F9F7] px-5 py-10 text-center">
              <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[#E4F5EC] text-[#07864B]">
                <MessagesSquare className="h-5 w-5" />
              </span>
              <p className="mt-3 text-sm font-bold text-[#101D3A]">No FAQs published yet</p>
              <p className="mx-auto mt-1 max-w-md text-[13px] leading-relaxed text-[#687A93]">
                Hospital staff add questions here. For anything you need right now, use Help &amp;
                Support in the menu.
              </p>
            </div>
          ) : filtered.length === 0 ? (
            <p className="mt-6 py-8 text-center text-sm text-[#687A93]">
              No question matches “{search.trim()}”.
            </p>
          ) : (
            <ul className="mt-5 divide-y divide-[#DFE9E4] overflow-hidden rounded-2xl border border-[#E3EDE7]">
              {filtered.map((faq) => (
                <li key={faq.id}>
                  <button
                    type="button"
                    onClick={() => setOpen(faq)}
                    className="flex w-full items-center gap-3 bg-white px-4 py-3.5 text-left transition hover:bg-[#F6F9F7]"
                  >
                    <span className="min-w-0 flex-1 text-[13.5px] font-semibold text-[#101D3A] sm:text-[14px]">
                      {faq.question}
                    </span>
                    <ChevronDown className="h-4 w-4 flex-shrink-0 text-[#07864B]" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}

          <p className="mt-5 text-[12.5px] leading-relaxed text-[#687A93]">
            Still need help? Use <span className="font-semibold text-[#26364C]">Help &amp; Support</span>{" "}
            in the menu to reach hospital staff.
          </p>
        </section>
      </div>

      <Dialog open={open != null} onOpenChange={(next) => (!next ? setOpen(null) : undefined)}>
        <DialogContent className="ace-scroll max-h-[80vh] w-[min(94vw,36rem)] max-w-xl overflow-y-auto border-[#DFE9E4] bg-white sm:rounded-2xl">
          <DialogHeader className="text-left">
            <DialogTitle className="pr-8 text-[#101D3A]">{open?.question ?? ""}</DialogTitle>
            <DialogDescription className="sr-only">
              Answer to the selected frequently asked question.
            </DialogDescription>
          </DialogHeader>
          {open ? (
            <div className="rounded-2xl border border-[#E3EDE7] bg-[#F6F9F7] px-4 py-4">
              <p className="whitespace-pre-line text-left text-[13.5px] leading-relaxed text-[#2A3B52]">
                {open.answer}
              </p>
            </div>
          ) : null}
          <Button
            type="button"
            variant="outline"
            className="justify-self-start rounded-xl border-[#DFE9E4] text-[#26364C]"
            onClick={() => setOpen(null)}
          >
            Close
          </Button>
        </DialogContent>
      </Dialog>
    </PatientLayout>
  );
}
