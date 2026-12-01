import { NavLink, useLocation } from "react-router-dom";

/**
 * The switch between the two screens of the Commercial area: "Projects" and "NECA labor units". It sits at the top of both lists so
 * either is one click from the other (Dashboard -> Commercial -> NECA labor units).
 */
export function CommercialTabs() {
  const onNeca = useLocation().pathname.startsWith("/commercial/neca");
  return (
    <nav aria-label="Commercial" className="mb-4 flex flex-wrap gap-2">
      <NavLink to="/commercial" end className={`btn ${onNeca ? "btn-secondary" : "btn-primary"}`} aria-current={onNeca ? undefined : "page"}>Projects</NavLink>
      <NavLink to="/commercial/neca" className={`btn ${onNeca ? "btn-primary" : "btn-secondary"}`} aria-current={onNeca ? "page" : undefined}>NECA labor units</NavLink>
    </nav>
  );
}
