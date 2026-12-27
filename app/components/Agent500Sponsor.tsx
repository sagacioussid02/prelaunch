import { SPONSORS } from "@/data/agent500/sponsors";
import { today } from "@/lib/agent500";
import { sponsorSlot } from "@/lib/agent500sponsor";

/** The month's sponsor line on Agent 500 pages, or the booking link when the slot is open. */
export default function Agent500Sponsor() {
  const slot = sponsorSlot(SPONSORS, today());
  if (slot.kind === "none") return null;
  if (slot.kind === "open") {
    return (
      <p className="muted" style={{ fontSize: 13, margin: "8px 0 24px" }}>
        Want your dev tool in front of teams fixing their agent readiness?{" "}
        <a href={slot.bookingUrl}>Sponsor The Agent 500</a>.
      </p>
    );
  }
  return (
    <div className="panel" style={{ margin: "8px 0 24px", padding: "12px 16px" }}>
      <span className="muted" style={{ fontSize: 12, textTransform: "uppercase", letterSpacing: 0.5 }}>Sponsored by </span>
      <a href={slot.url} rel="sponsored noopener" target="_blank" style={{ fontWeight: 700 }}>{slot.name}</a>
      <span className="muted">: {slot.tagline}</span>
      {slot.bookingUrl ? (
        <span className="muted" style={{ fontSize: 12 }}>
          {" "}· <a href={slot.bookingUrl}>Sponsor a month</a>
        </span>
      ) : null}
    </div>
  );
}
