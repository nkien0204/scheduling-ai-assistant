import { NavLink } from "react-router-dom";
import { supabase } from "../lib/supabaseClient";

const LINKS = [
  { to: "/", label: "Dashboard", end: true },
  { to: "/connections", label: "Connections", end: false },
  { to: "/schedule-items", label: "Schedule items", end: false },
];

// Rendered on every protected page (via ProtectedRoute) so a user can always
// reach the other pages and sign out without editing the URL.
export function AppNav() {
  return (
    <nav className="app-nav">
      <div className="app-nav__inner">
        <div className="app-nav__links">
          {LINKS.map((link) => (
            <NavLink
              key={link.to}
              to={link.to}
              end={link.end}
              className={({ isActive }) => "app-nav__link" + (isActive ? " app-nav__link--active" : "")}
            >
              {link.label}
            </NavLink>
          ))}
        </div>
        <button className="app-nav__signout" onClick={() => supabase.auth.signOut()}>
          Sign out
        </button>
      </div>
    </nav>
  );
}
