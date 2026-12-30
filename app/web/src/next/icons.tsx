/** One icon family: 1.75 stroke, round caps. Generated once from the approved design; edit paths here. */
const PATHS = {
  menu:"M4 7h16M4 12h16M4 17h10", back:"M15 5l-7 7 7 7", chev:"M9 6l6 6-6 6", down:"M6 9l6 6 6-6", up:"M6 15l6-6 6 6",
  x:"M6 6l12 12M18 6L6 18", plus:"M12 5v14M5 12h14",
  mic:"M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3",
  micoff:"M9 9v3a3 3 0 0 0 5 2.2M15 10.5V6a3 3 0 0 0-5.7-1.3M5.5 11.5a6.5 6.5 0 0 0 10.6 5M18.5 11.5c0 .9-.2 1.8-.5 2.6M12 18v3M4 4l16 16",
  call:"M4 10v4M8 7v10M12 4v16M16 8v8M20 10.5v3",
  handset:"M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z",
  stop:"M7 7h10v10H7z", play:"M8 5.5v13l11-6.5z", pause:"M8.5 5v14M15.5 5v14", more:"M5 12h.01M12 12h.01M19 12h.01",
  reply:"M9 7L4 12l5 5M4 12h10a6 6 0 0 1 6 6v1", copy:"M9 9h10v11H9zM5 15V4h10",
  speaker:"M4 9.5v5h3.5L12 18V6L7.5 9.5H4zM15.5 9a4 4 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11",
  check:"M5 12.5l4.5 4.5L19 7.5", clock:"M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z",
  alert:"M12 9v4.5M12 16.5h.01M10.3 3.9L2.6 17.5a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z",
  search:"M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4", bell:"M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15L6 16zM10 20.5a2 2 0 0 0 4 0",
  gear:"M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19 12c0-.4 0-.8-.1-1.2l2-1.5-2-3.4-2.3.9a7 7 0 0 0-2-1.2L14.2 3h-4l-.4 2.6a7 7 0 0 0-2 1.2l-2.3-.9-2 3.4 2 1.5a7 7 0 0 0 0 2.4l-2 1.5 2 3.4 2.3-.9a7 7 0 0 0 2 1.2l.4 2.6h4l.4-2.6a7 7 0 0 0 2-1.2l2.3.9 2-3.4-2-1.5c.1-.4.1-.8.1-1.2z",
  today:"M3 17h18M7 17a5 5 0 0 1 10 0M12 5v3M5.5 8.5l2 2M18.5 8.5l-2 2M6 21h12",
  work:"M6 4v11a3 3 0 0 0 3 3h3M6 9h6M12 6.5h7v5h-7zM12 15.5h7v5h-7z",
  review:"M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 12.5l3 3 5-6",
  inbox:"M4 13l2.5-8h11L20 13v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-5zM4 13h5a3 3 0 0 0 6 0h5",
  money:"M12 3l8 3v6c0 4.5-3.2 7.8-8 9-4.8-1.2-8-4.5-8-9V6l8-3zM9 12.5l2.2 2.2 4.3-4.7",
  calendar:"M5 6h14a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1zM4 10h16M8 3v4M16 3v4",
  library:"M4 7a2 2 0 0 1 2-2h4l2 2.5h6a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7z",
  team:"M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20a6 6 0 0 1 12 0M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14.5a6 6 0 0 1 3 5.5",
  plug:"M9 3v5M15 3v5M7 8h10v4a5 5 0 0 1-10 0V8zM12 17v4",
  finger:"M12 10a2 2 0 0 0-2 2c0 1-.1 2.5-.3 4M14 13.1c0 2.4 0 6.4-1 8.9M17.3 21c.1-.6.4-2.3.5-3M2 12a10 10 0 0 1 18-6M2 16h.01M21.8 16c.2-2 .1-5.4 0-6M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .3-2M8.7 22c.2-.7.4-1.3.5-2M9 6.8a6 6 0 0 1 9 5.2v2",
  screen:"M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM8 21h8M12 17v4",
  rec:"M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10z", standby:"M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z",
  expand:"M8 4H4v4M16 4h4v4M8 20H4v-4M16 20h4v-4", shrink:"M4 9h5V4M20 9h-5V4M4 15h5v5M20 15h-5v5",
  cc:"M4 6h16v12H4zM8 11h3M8 14h6M14 11h2", trash:"M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13",
  share:"M12 15V4M8 7.5L12 4l4 3.5M5 13v5a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-5", bookmark:"M7 4h10v16l-5-4-5 4V4z",
  bolt:"M13 3L5 13.5h6L10 21l8-10.5h-6L13 3z", sendto:"M5 12h13M13 7l5 5-5 5", download:"M12 4v11M8 11.5l4 3.5 4-3.5M5 19h14",
  eye:"M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z",
  eyeoff:"M10 6c.6-.1 1.300-.2 2-.2 6 0 9.500 6.200 9.500 6.200s-.8 1.500-2.400 3M14.500 14.500a3.500 3.500 0 0 1-5-5M6.500 7.500C4 9.200 2.500 12 2.500 12S6 18.500 12 18.500c1.500 0 2.800-.4 4-1M4 4l16 16",
  lock:"M7 11V8a5 5 0 0 1 10 0v3M6 11h12v9H6z", image:"M4 5h16v14H4zM4 15l4.5-4.5 4 4 2.500-2.500L20 17M15.500 9.500h.01",
  file:"M7 3h7l4 4v14H7zM14 3v4h4", link:"M10 14a4 4 0 0 0 5.700 0l3-3a4 4 0 0 0-5.700-5.700l-1 1M14 10a4 4 0 0 0-5.700 0l-3 3A4 4 0 0 0 11 18.700l1-1",
  refresh:"M20 5v5h-5M4 19v-5h5M19.500 10A8 8 0 0 0 5.600 8M4.500 14a8 8 0 0 0 13.900 2",
  grid:"M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z", list:"M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01",
  sun:"M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.500 1.500M17.500 17.500L19 19M19 5l-1.500 1.500M6.500 17.500L5 19",
  side:"M4 5h16v14H4zM9 5v14", user:"M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM5 20a7 7 0 0 1 14 0",
  info:"M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v5M12 8h.01",
  globe:"M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c2.500 2.500 3.500 5.500 3.500 9s-1 6.500-3.500 9c-2.500-2.500-3.500-5.500-3.500-9s1-6.500 3.500-9z",
  camera:"M4 8h3l1.500-2h7L17 8h3v11H4zM12 11a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  edit:"M5 19l1-4L16.500 4.500l3 3L9 18l-4 1zM14.500 6.500l3 3", hold:"M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM10 9v6M14 9v6",
  steer:"M5 19L19 5M19 5h-7M19 5v7", queue:"M5 7h14M5 12h14M5 17h8",
  idea:"M12 4l1.800 4.700 4.700 1.800-4.700 1.800L12 17l-1.800-4.700-4.700-1.800 4.700-1.800L12 4zM19 16l.7 1.800 1.800.7-1.800.7-.7 1.800-.7-1.800-1.800-.7 1.800-.7L19 16z",
  cloud:"M7 18h10a4 4 0 0 0 .6-7.950A6 6 0 0 0 6.200 11.100 3.500 3.500 0 0 0 7 18z", rain:"M7 14h10a4 4 0 0 0 .6-7.950A6 6 0 0 0 6.200 7.100 3.500 3.500 0 0 0 7 14zM8 17.500l-1 3M12.500 17.500l-1 3M17 17.500l-1 3",
  snow:"M12 3v18M4.200 7.500l15.600 9M19.800 7.500l-15.600 9M9.500 4.500L12 7l2.500-2.500M9.500 19.500L12 17l2.500 2.500", wind:"M3 9h11a2.500 2.500 0 1 0-2.500-2.500M3 13h15a2.500 2.500 0 1 1-2.500 2.500M3 17h8a2 2 0 1 1-2 2",
  temp:"M10 13.500V5a2 2 0 0 1 4 0v8.500a4 4 0 1 1-4 0zM12 9v8", mail:"M4 6h16v12H4zM4 7l8 6 8-6", person:"M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4.500 20a7.500 7.500 0 0 1 15 0",
  car:"M4 16v-4l2-5h12l2 5v4zM4 12h16M7 16v2.500M17 16v2.500M7.500 14h.01M16.500 14h.01", home:"M4 11l8-7 8 7v9h-5v-6H9v6H4z", dot:"M12 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4z",
  repeat:"M4 11V9a3 3 0 0 1 3-3h11M15 3l3 3-3 3M20 13v2a3 3 0 0 1-3 3H6M9 21l-3-3 3-3",
  activity:"M3 12h4l3-7 4 14 3-7h4",
  phone:"M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM11 18h2", laptop:"M5 5h14v10H5zM3 19h18",

  fwd:"M9 5l7 7-7 7", term:"M4 5h16v14H4zM8 10l3 2.5L8 15M13 15h3", chat:"M5 5h14v10H10l-5 4V5z",
  ext:"M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5",
  panel:"M4 5h16v14H4zM14 5v14", server:"M4 5h16v6H4zM4 13h16v6H4zM8 8h.01M8 16h.01", upload:"M12 16V5M8 8.5L12 5l4 3.5M5 19h14",
  cursor:"M6 4l12 7-5 1.5L10.5 18 6 4z", gauge:"M5 17a8 8 0 1 1 14 0M12 13l3.5-4",
};
const ALIAS: Record<string, keyof typeof PATHS> = { connections: "plug", folder: "library", moon: "standby", routines: "repeat", web: "globe", files: "library", preview: "screen", gallery: "image", settings: "gear" };
export type IconName = keyof typeof PATHS | "connections" | "folder" | "moon" | "routines" | "web" | "files" | "preview" | "gallery" | "settings";
const FILLED = new Set(["stop", "play", "rec", "bolt"]);
/** These point along the line, so they turn round where it runs from right to left. */
const TURNS = new Set(["back", "chev", "fwd", "reply", "sendto", "steer", "side", "panel", "list", "menu", "ext", "chat", "term"]);

export function Icon({ name, size = 20 }: { name: string; size?: number }) {
  const d = PATHS[(ALIAS[name] ?? name) as keyof typeof PATHS] ?? PATHS.info;
  const f = FILLED.has(name);
  return (
    <svg className={TURNS.has(name) ? "turns" : undefined} width={size} height={size} viewBox="0 0 24 24" fill={f ? "currentColor" : "none"} stroke={f ? "none" : "currentColor"} strokeWidth={name === "more" ? 2.6 : name === "pause" ? 2.4 : 1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}
