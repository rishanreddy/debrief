/** The Debrief mark: the robot with a finding balloon pinned to it. Shared by the sidebar and the headset page. */
export function BrandMark() {
  return <svg viewBox="0 0 64 64" fill="none" aria-hidden="true">
    <rect x="0.5" y="0.5" width="63" height="63" rx="15" fill="#0b0b0d" stroke="currentColor" strokeOpacity="0.14" />
    <g strokeLinejoin="round" strokeLinecap="round" strokeWidth="2.6">
      <path d="M27 22 41 30 27 38 13 30Z" fill="#fff" fillOpacity=".16" stroke="#f4f4f5" />
      <path d="M13 30 27 38V53L13 45Z" fill="#fff" fillOpacity=".07" stroke="#f4f4f5" />
      <path d="M27 38 41 30V45L27 53Z" stroke="#f4f4f5" />
      <path d="M41 30 46.5 21.5" stroke="#5b8cff" />
    </g>
    <circle cx="49" cy="17" r="8.5" fill="#3b6ff5" stroke="#0b0b0d" strokeWidth="2.5" />
    <circle cx="49" cy="17" r="2.6" fill="#fff" />
  </svg>;
}
