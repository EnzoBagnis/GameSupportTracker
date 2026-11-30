// Shared config — imported by the browser AND by scripts/fetch-data.mjs.
// Keep this file free of DOM / Node specific APIs.

export const SHEET_ID = "1iuzDTOAvdoNe8Ne8i461qGNucg5OuEoF-Ikqs8aUQZw";
export const SHEET_URL = `https://docs.google.com/spreadsheets/d/${SHEET_ID}`;

// Order = display order. `gid` comes from the sheet URL.
export const TABS = [
  { name: "Playable Worlds", gid: "58422002", releases: true },
  { name: "Tools & Meta", gid: "857819707", releases: true },
  {
    name: "Core Verified", gid: "1675722515",
    csvOnly: true,                       // tab hidden since Aug 2026 → CSV only
    fixedStatus: "Core Verified",
    linkTemplate: (name) => `https://archipelago.gg/games/${encodeURIComponent(name)}/info/en`,
  },
];

// Category renamed from "Games with PopTracker" in Sep 2026.
export const POPTRACKER_API =
  "https://archipelago.miraheze.org/w/api.php?action=query&list=categorymembers" +
  "&cmtitle=Category:Implementations_with_PopTracker&cmlimit=500&format=json&origin=*";

export const POPTRACKER_WIKI = "https://archipelago.miraheze.org/wiki/";

// Optional Cloudflare Worker that proxies the Steam Web API (see worker/).
// Leave empty to hide the Steam section.
export const STEAM_PROXY_URL = "";

export const STATUS_ORDER = {
  "Stable": 0, "Unstable": 1, "Broken on Main": 2, "Core Verified": 3,
};

// Bump when the shape of data/latest.json changes in a breaking way
export const DATA_VERSION = 2;
