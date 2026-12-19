import type { SupportSheetRow } from "./types.ts";
import type { Units } from "./units.ts";

type Seat = NonNullable<SupportSheetRow["verticalSeat"]>;
export type SeatState = Seat["operating"];

export function seatChange({ sustained, operating }: Seat) {
  if (sustained === "unknown" || operating === "unknown") return "Unknown";
  if (sustained === operating) return operating === "open" ? "Open both" : "Closed both";
  return operating === "open" ? "Lift-off" : "Seats";
}

export function seatOpening(u: Units, value: number | undefined): string {
  const text = u.fmt("displacement", value, 4);
  return value && Number(text) === 0 ? u.value("displacement", value).toExponential(3) : text;
}
