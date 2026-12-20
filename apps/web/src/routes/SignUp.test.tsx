import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { SignUp } from "./SignUp";

const signUp = vi.fn();
vi.mock("../lib/supabaseClient", () => ({
  supabase: { auth: { signUp: (args: unknown) => signUp(args) } },
}));

afterEach(() => {
  cleanup();
  signUp.mockReset();
});

function renderSignUp() {
  return render(
    <MemoryRouter initialEntries={["/sign-up"]}>
      <Routes>
        <Route path="/sign-up" element={<SignUp />} />
        <Route path="/" element={<p>Dashboard page</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

function fillAndSubmit(email: string, password: string) {
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: email } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: password } });
  fireEvent.click(screen.getByRole("button", { name: "Sign up" }));
}

describe("SignUp", () => {
  it("navigates straight to the dashboard when sign-up returns a session", async () => {
    signUp.mockResolvedValue({ data: { session: { access_token: "a-token" } }, error: null });
    renderSignUp();

    fillAndSubmit("student@example.com", "a-password");

    await waitFor(() => expect(screen.getByText("Dashboard page")).toBeInTheDocument());
  });

  it("shows a confirmation message when sign-up requires email confirmation", async () => {
    signUp.mockResolvedValue({ data: { session: null }, error: null });
    renderSignUp();

    fillAndSubmit("student@example.com", "a-password");

    await waitFor(() =>
      expect(screen.getByText("Check your email to confirm your account, then sign in.")).toBeInTheDocument(),
    );
    expect(screen.queryByText("Dashboard page")).not.toBeInTheDocument();
  });

  it("shows the error message and stays on the form when sign-up fails", async () => {
    signUp.mockResolvedValue({ data: { session: null }, error: { message: "Email already registered" } });
    renderSignUp();

    fillAndSubmit("student@example.com", "a-password");

    await waitFor(() => expect(screen.getByText("Email already registered")).toBeInTheDocument());
    expect(screen.getByLabelText("Email")).toBeInTheDocument();
  });
});
