// Percent geometry lets a single pair of highlights follow the rounded edge of
// a compact search panel or a full-screen dialog without measuring the dialog.
export default function AuroraRim(){
  return <svg className="aurora-rim" aria-hidden="true" focusable="false" fill="none" pointerEvents="none">
    <rect width="100%" height="100%" pathLength="1000" stroke="currentColor" opacity=".7" strokeWidth="2"/>
    <g stroke="currentColor" strokeLinecap="round">
      <rect width="100%" height="100%" pathLength="1000" strokeDasharray="82 418" strokeWidth="5" opacity=".22"/>
      <rect width="100%" height="100%" pathLength="1000" strokeDasharray="42 458" strokeWidth="4" opacity=".62"/>
      <rect width="100%" height="100%" pathLength="1000" strokeDasharray="19 481" strokeWidth="3.5" stroke="white"/>
    </g>
  </svg>;
}
