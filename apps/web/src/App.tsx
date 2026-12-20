import { Navigate, Route, Routes } from "react-router-dom";
import { ProtectedRoute } from "./components/ProtectedRoute";
import { Connections } from "./routes/Connections";
import { Dashboard } from "./routes/Dashboard";
import { ScheduleItems } from "./routes/ScheduleItems";
import { SignIn } from "./routes/SignIn";
import { SignUp } from "./routes/SignUp";

export function App() {
  return (
    <Routes>
      <Route path="/sign-in" element={<SignIn />} />
      <Route path="/sign-up" element={<SignUp />} />
      <Route element={<ProtectedRoute />}>
        <Route path="/" element={<Dashboard />} />
        <Route path="/connections" element={<Connections />} />
        <Route path="/schedule-items" element={<ScheduleItems />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
