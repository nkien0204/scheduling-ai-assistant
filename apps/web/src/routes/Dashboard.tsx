import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { healthResponseSchema, meResponseSchema } from "@scheduling/shared";
import { getJson } from "../lib/api";
import { supabase } from "../lib/supabaseClient";

// Placeholder for F4. For M1 this only proves sign-in and the API are wired together.
export function Dashboard() {
  const [apiStatus, setApiStatus] = useState("checking…");
  const [me, setMe] = useState("checking…");

  useEffect(() => {
    getJson("/api/health", healthResponseSchema)
      .then((r) => setApiStatus(`ok (${r.time})`))
      .catch((e) => setApiStatus(`unreachable: ${(e as Error).message}`));
    getJson("/api/me", meResponseSchema)
      .then((r) => setMe(r.email ?? r.id))
      .catch((e) => setMe(`error: ${(e as Error).message}`));
  }, []);

  return (
    <div className="page">
      <div className="panel-hero">
        <h1>Dashboard</h1>
        <p>Signed in as {me}</p>
      </div>
      <div className="panel">
        <p>
          API status: <span className="mono">{apiStatus}</span>
        </p>
        <Link to="/connections">Manage connections</Link>
        <br />
        <Link to="/schedule-items">Schedule items</Link>
        <br />
        <br />
        <button onClick={() => supabase.auth.signOut()}>Sign out</button>
      </div>
    </div>
  );
}
