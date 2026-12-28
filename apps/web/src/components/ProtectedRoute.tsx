import { useEffect, useState } from "react";
import { Navigate, Outlet } from "react-router-dom";
import type { Session } from "@supabase/supabase-js";
import { AppNav } from "./AppNav";
import { ChatBox } from "./ChatBox";
import { supabase } from "../lib/supabaseClient";

// Every page except sign-in requires a session (F1).
export function ProtectedRoute() {
  const [session, setSession] = useState<Session | null | "loading">("loading");

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: subscription } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next);
    });
    return () => subscription.subscription.unsubscribe();
  }, []);

  if (session === "loading") return null;
  if (!session) return <Navigate to="/sign-in" replace />;
  return (
    <>
      <AppNav />
      <Outlet />
      <ChatBox />
    </>
  );
}
