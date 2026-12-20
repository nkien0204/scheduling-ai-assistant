import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { SignIn } from "./SignIn";

const signInWithPassword = vi.fn();
vi.mock("../lib/supabaseClient", () => ({
  supabase: { auth: { signInWithPassword: (args: unknown) => signInWithPassword(args) } },
}));

afterEach(() => {
  cleanup();
  signInWithPassword.mockReset();
});

function renderSignIn() {
  return render(
    <MemoryRouter initialEntries={["/sign-in"]}>
      <Routes>
        <Route path="/sign-in" element={<SignIn />} />
        <Route path="/" element={<p>Dashboard page</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

function fillAndSubmit(email: string, password: string) {
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: email } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: password } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
}

describe("SignIn", () => {
  it("navigates to the dashboard on a successful sign-in", async () => {
    signInWithPassword.mockResolvedValue({ error: null });
    renderSignIn();

    fillAndSubmit("student@example.com", "correct-password");

    await waitFor(() => expect(screen.getByText("Dashboard page")).toBeInTheDocument());
    expect(signInWithPassword).toHaveBeenCalledWith({ email: "student@example.com", password: "correct-password" });
  });

  it("shows the error message and stays on the page when sign-in fails", async () => {
    signInWithPassword.mockResolvedValue({ error: { message: "Invalid login credentials" } });
    renderSignIn();

    fillAndSubmit("student@example.com", "wrong-password");

    await waitFor(() => expect(screen.getByText("Invalid login credentials")).toBeInTheDocument());
    expect(screen.queryByText("Dashboard page")).not.toBeInTheDocument();
  });
});
