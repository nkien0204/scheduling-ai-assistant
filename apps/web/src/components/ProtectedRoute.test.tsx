// Covers F1 (business-requirements.md §F1): every page except sign-in requires a session.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { Session } from "@supabase/supabase-js";
import { ProtectedRoute } from "./ProtectedRoute";

const getSession = vi.fn();
let authStateCallback: ((event: string, session: Session | null) => void) | undefined;

vi.mock("../lib/supabaseClient", () => ({
  supabase: {
    auth: {
      getSession: () => getSession(),
      onAuthStateChange: (cb: (event: string, session: Session | null) => void) => {
        authStateCallback = cb;
        return { data: { subscription: { unsubscribe: vi.fn() } } };
      },
    },
  },
}));

afterEach(() => {
  cleanup();
  getSession.mockReset();
  authStateCallback = undefined;
});

function renderProtected() {
  return render(
    <MemoryRouter initialEntries={["/dashboard"]}>
      <Routes>
        <Route path="/sign-in" element={<p>Sign in page</p>} />
        <Route element={<ProtectedRoute />}>
          <Route path="/dashboard" element={<p>Dashboard page</p>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

describe("ProtectedRoute", () => {
  it("renders nothing while the session is loading", () => {
    getSession.mockReturnValue(new Promise(() => {}));

    renderProtected();

    expect(screen.queryByText("Dashboard page")).not.toBeInTheDocument();
    expect(screen.queryByText("Sign in page")).not.toBeInTheDocument();
  });

  it("redirects to sign-in when there is no session", async () => {
    getSession.mockResolvedValue({ data: { session: null } });

    renderProtected();

    await waitFor(() => expect(screen.getByText("Sign in page")).toBeInTheDocument());
  });

  it("renders the protected route when a session exists", async () => {
    getSession.mockResolvedValue({ data: { session: { access_token: "a-token" } } });

    renderProtected();

    await waitFor(() => expect(screen.getByText("Dashboard page")).toBeInTheDocument());
  });

  it("reacts to a sign-out event by redirecting to sign-in", async () => {
    getSession.mockResolvedValue({ data: { session: { access_token: "a-token" } } });

    renderProtected();
    await waitFor(() => expect(screen.getByText("Dashboard page")).toBeInTheDocument());

    authStateCallback?.("SIGNED_OUT", null);

    await waitFor(() => expect(screen.getByText("Sign in page")).toBeInTheDocument());
  });
});
