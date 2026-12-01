import { clockLabel, toMinutes } from "./chicago-time";
import type { Area, AreaKind, HoursRule, Place } from "./types";

// Places golfers asked for (added_places in the database). Until an admin
// approves one, only the golfer who asked can see it, post there, or read its
// reports; the database enforces that (supabase/migrations/20261129010000_added_places.sql).

export type AddedStatus = "pending" | "approved" | "rejected";

export type AddedPlaceRow = {
  id: string;
  name: string;
  neighborhood: string;
  address: string;
  lat: number;
  lon: number;
  kind: Place["kind"];
  areas: Area[];
  hours: HoursRule[] | "24/7";
  hours_note: string;
  website: string;
  status: AddedStatus;
  admin_note: string | null;
  created_at: string;
  decided_at: string | null;
};

export const ADDED_PLACE_FIELDS = "id, name, neighborhood, address, lat, lon, kind, areas, hours, hours_note, website, status, admin_note, created_at, decided_at";

export const isAddedId = (id: string) => /^added-[a-z0-9]{6,20}$/.test(id);

export function toPlace(r: AddedPlaceRow, mine: boolean): Place {
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    neighborhood: r.neighborhood,
    address: r.address,
    lat: r.lat,
    lon: r.lon,
    website: r.website,
    areas: r.areas,
    hours: r.hours,
    hoursNote: r.hours_note ? `From the golfer who added it: ${r.hours_note}` : "Hours from the golfer who added it.",
    seasons: [],
    added: { status: r.status, mine, adminNote: r.admin_note, requestedAt: r.created_at },
  };
}

// Whether a place is private (only its requester sees it): asked for, and not approved.
export const isPrivate = (p: Place) => !!p.added && p.added.status !== "approved";

// What the request form offers, with the labels the app shows.
export const AREA_CHOICES: { kind: AreaKind; label: string }[] = [
  { kind: "range", label: "Driving range" },
  { kind: "bays", label: "Hitting bays" },
  { kind: "chipping", label: "Short game area" },
  { kind: "bunker", label: "Practice bunker" },
  { kind: "putting", label: "Putting green" },
];

// The areas a request sends: the kinds picked, in the app's order, indoor or
// outdoor together. Simulator places are one indoor "Simulator bays" area.
export function requestAreas(kind: Place["kind"], picked: AreaKind[], indoor: boolean): Area[] {
  if (kind === "sim") return [{ id: "bays", kind: "bays", label: "Simulator bays", outdoor: false }];
  return AREA_CHOICES.filter((c) => picked.includes(c.kind)).map((c) => ({ id: c.kind, kind: c.kind, label: c.label, outdoor: !indoor }));
}

// The hours a request sends: open all day, every day ("24/7"), or the same
// times every day (the admin can set different days later).
export function requestHours(allDay: boolean, open: string, close: string): HoursRule[] | "24/7" {
  return allDay ? "24/7" : [{ days: [0, 1, 2, 3, 4, 5, 6], open, close }];
}

// The database's checks (supabase/migrations/20261129010000_added_places.sql)
// name the field that failed. Say which one, in words, never the raw error.
const FIELD_ERRORS: [string, string][] = [
  ["added_places_name", "The name should be 3 to 80 characters."],
  ["added_places_neighborhood", "The town or neighborhood should be 2 to 60 characters."],
  ["added_places_address", "The address can be at most 160 characters."],
  ["added_places_lat", "Put the pin on the map again."],
  ["added_places_lon", "Put the pin on the map again."],
  ["added_places_kind", "Pick what kind of place it is."],
  ["added_places_areas", "Pick at least one thing you can practice there."],
  ["added_places_hours_note", "The note about the hours can be at most 200 characters."],
  ["added_places_hours", "Check the opening and closing times: each needs the hour, the minutes and AM or PM."],
  ["added_places_website", "The website should start with https:// and have no spaces."],
];

export function requestErrorMessage(raw: string): string {
  // Longest names first, so "added_places_hours_note" isn't read as "added_places_hours".
  const hit = [...FIELD_ERRORS].sort((a, b) => b[0].length - a[0].length).find(([name]) => raw.includes(`"${name}"`));
  return hit ? `${hit[1]} Nothing was sent; fix it and try again.` : "Couldn't send it. Nothing was saved; check the form and try again in a minute.";
}

// What a golfer sent, as saved: shown on their pending place's page, so they
// can check every detail made it (and say what to fix if not).
export function sentDetails(p: Place): { label: string; value: string }[] {
  const hours =
    p.hours === "24/7"
      ? "Open 24 hours, every day"
      : p.hours.map((r) => `${r.days.length === 7 ? "Every day" : `${r.days.length} days a week`}, ${clockLabel(toMinutes(r.open))} to ${clockLabel(toMinutes(r.close))}`).join("; ");
  const indoor = p.areas.every((a) => !a.outdoor);
  return [
    { label: "Where", value: [p.address, p.neighborhood].filter(Boolean).join(" · ") },
    { label: "Hours", value: hours },
    { label: "Has", value: `${p.areas.map((a) => a.label).join(", ")} (${indoor ? "indoors" : "outdoors"})` },
    ...(p.website ? [{ label: "Website", value: p.website }] : []),
  ];
}
