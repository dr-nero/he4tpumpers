import React, { useEffect, useState } from "react";
import { Icon } from "../icons.jsx";
import { setSessionToken } from "../api.js";

const USERS = [
  { id: "anna", label: "Anna Weber", role: "Field Consultant" },
  { id: "ben", label: "Ben Hoffmann", role: "Field Consultant" },
  { id: "admin", label: "Admin Planner", role: "Lead Planner" },
];

export function AuthBanner({
  authError,
  authStatus,
  user,
  currentUserInfo,
  sessionToken,
  api,
  onChangeUser,
  onAuthenticated,
  onLogout,
  openModal,
  onOpenModal,
  onCloseModal,
}) {
  const [selectedUser, setSelectedUser] = useState(user || "anna");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [challenge, setChallenge] = useState(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  useEffect(() => {
    setSelectedUser(user || "anna");
  }, [user]);

  useEffect(() => {
    if (!openModal) setErrorMsg("");
  }, [openModal]);

  const require2fa =
    Boolean(authStatus?.require2fa) || authError?.code === "two_factor_required";
  const needsAuth = Boolean(
    authError &&
      (authError.status === 401 ||
        authError.code === "two_factor_required" ||
        authError.code === "unauthenticated"),
  );

  async function handleStart2fa(e) {
    e.preventDefault();
    setBusy(true);
    setErrorMsg("");
    try {
      const trimmedPhone = phoneNumber.trim();
      const res = await api.start2fa({
        userId: selectedUser,
        ...(trimmedPhone ? { phoneNumber: trimmedPhone } : {}),
      });
      setChallenge(res);
      setCode("");
    } catch (err) {
      setErrorMsg(err?.message || "Could not start 2FA verification");
    } finally {
      setBusy(false);
    }
  }

  async function handleVerify2fa(e) {
    e.preventDefault();
    if (!challenge?.challengeId) return;
    setBusy(true);
    setErrorMsg("");
    try {
      const res = await api.verify2fa({
        challengeId: challenge.challengeId,
        code: code.trim(),
      });
      if (res?.token) setSessionToken(res.token);
      setChallenge(null);
      setCode("");
      onChangeUser?.(res?.user?.id || selectedUser);
      onAuthenticated?.(res);
      onCloseModal?.();
    } catch (err) {
      setErrorMsg(err?.message || "Verification failed — check your code and try again");
    } finally {
      setBusy(false);
    }
  }

  async function handleLogout() {
    setBusy(true);
    setErrorMsg("");
    try {
      await api.logout();
    } catch {
      // Clear local session token even if backend session already expired
    } finally {
      setSessionToken("");
      setChallenge(null);
      setCode("");
      setBusy(false);
      onLogout?.();
    }
  }

  function handleQuickSwitch(nextUser) {
    setSelectedUser(nextUser);
    onChangeUser?.(nextUser);
    if (!require2fa) onCloseModal?.();
  }

  return (
    <>
      {needsAuth && (
        <div
          className="banner bad"
          role="alert"
          style={{
            margin: "10px 16px 0",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <Icon n="lock" s={16} />
            <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <strong>
                {authError?.code === "two_factor_required"
                  ? "Two-factor verification required"
                  : "Sign in required"}
              </strong>
              <span style={{ fontSize: 12.5 }}>
                {authError?.message ||
                  "Verify your consultant session with Vonage 2FA to access live site visits."}
              </span>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {!require2fa && (
              <select
                className="select"
                style={{ width: "auto", minHeight: 32, padding: "4px 8px", fontSize: 12.5 }}
                aria-label="Select consultant account"
                value={user}
                onChange={(e) => handleQuickSwitch(e.target.value)}
              >
                {USERS.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.label} ({u.id})
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => onOpenModal?.()}
            >
              <Icon n="shield" s={14} /> Verify 2FA
            </button>
          </div>
        </div>
      )}

      {openModal && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="auth-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget && !needsAuth) onCloseModal?.();
          }}
        >
          <div className="modal-panel" style={{ maxWidth: 460 }}>
            <div
              style={{
                display: "flex",
                alignItems: "flex-start",
                justifyContent: "space-between",
                gap: 12,
                padding: "16px 18px",
                borderBottom: "1px solid var(--line)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <span
                  style={{
                    width: 36,
                    height: 36,
                    borderRadius: 10,
                    background: "var(--primary-soft)",
                    color: "var(--primary-ink)",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Icon n="shield" s={18} />
                </span>
                <div>
                  <h2 id="auth-modal-title" style={{ margin: 0, fontSize: 16 }}>
                    Consultant Account &amp; 2FA
                  </h2>
                  <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                    {require2fa
                      ? "Vonage Verify 2FA is enforced by the server."
                      : "Switch consultant account or verify a 2FA bearer session."}
                  </div>
                </div>
              </div>
              {!needsAuth && (
                <button
                  type="button"
                  className="icon-btn ghost"
                  aria-label="Close authentication modal"
                  onClick={() => onCloseModal?.()}
                >
                  <Icon n="x" s={18} />
                </button>
              )}
            </div>

            <div
              style={{
                padding: "16px 18px",
                overflowY: "auto",
                display: "flex",
                flexDirection: "column",
                gap: 14,
              }}
            >
              {sessionToken && currentUserInfo && (
                <div
                  className="banner ok"
                  style={{ alignItems: "center", justifyContent: "space-between" }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <Icon n="checkCircle" s={16} />
                    <div>
                      <strong>{currentUserInfo.name || currentUserInfo.id}</strong>
                      <div style={{ fontSize: 11.5 }}>
                        {currentUserInfo.role || "consultant"} · 2FA bearer session active
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy}
                    onClick={handleLogout}
                  >
                    Sign Out
                  </button>
                </div>
              )}

              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-secondary)" }}>
                  Consultant Account
                </span>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8 }}>
                  {USERS.map((u) => {
                    const active = selectedUser === u.id;
                    return (
                      <button
                        key={u.id}
                        type="button"
                        className={"tag-chip" + (active ? " active" : "")}
                        style={{
                          flexDirection: "column",
                          alignItems: "flex-start",
                          borderRadius: "var(--r-sm)",
                          padding: "8px 10px",
                          gap: 2,
                        }}
                        onClick={() => {
                          setSelectedUser(u.id);
                          setChallenge(null);
                          setErrorMsg("");
                        }}
                      >
                        <span style={{ fontSize: 12.5 }}>{u.label}</span>
                        <span style={{ fontSize: 10.5, opacity: 0.78 }}>{u.id}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {!require2fa && (
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => handleQuickSwitch(selectedUser)}
                >
                  <Icon n="user" s={15} /> Switch to {selectedUser} (Dev Header)
                </button>
              )}

              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: "var(--ink-muted)",
                  textTransform: "uppercase",
                  letterSpacing: "0.06em",
                }}
              >
                <span style={{ flex: 1, height: 1, background: "var(--line)" }} />
                <span>Vonage Verify 2FA</span>
                <span style={{ flex: 1, height: 1, background: "var(--line)" }} />
              </div>

              {!challenge ? (
                <form
                  onSubmit={handleStart2fa}
                  style={{ display: "flex", flexDirection: "column", gap: 10 }}
                >
                  <label style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                    <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-secondary)" }}>
                      Phone Number (E.164, optional if set on user)
                    </span>
                    <input
                      type="tel"
                      className="input"
                      placeholder="+49 170 1234567"
                      value={phoneNumber}
                      onChange={(e) => setPhoneNumber(e.target.value)}
                      autoComplete="tel"
                    />
                    <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                      Provider: {authStatus?.vonageVerifyProvider || "dev_mock / auto"}
                    </span>
                  </label>

                  {errorMsg && <div className="banner bad">{errorMsg}</div>}

                  <button type="submit" className="btn btn-primary" disabled={busy}>
                    <Icon n="phone" s={15} />
                    {busy ? "Sending verification code..." : "Send Verification Code"}
                  </button>
                </form>
              ) : (
                <form
                  onSubmit={handleVerify2fa}
                  style={{ display: "flex", flexDirection: "column", gap: 10 }}
                >
                  <div className="banner">
                    <Icon n="phone" s={16} />
                    <div>
                      <strong>Code sent ({challenge.provider})</strong>
                      <div style={{ fontSize: 12 }}>
                        Enter the 4–8 digit OTP code to unlock your live session.
                      </div>
                    </div>
                  </div>

                  {challenge.devCode && (
                    <div
                      className="banner warn"
                      style={{ alignItems: "center", justifyContent: "space-between" }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <Icon n="spark" s={14} />
                        <span>
                          Dev code: <strong className="mono">{challenge.devCode}</strong>
                        </span>
                      </div>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setCode(String(challenge.devCode))}
                      >
                        Fill code
                      </button>
                    </div>
                  )}

                  <label style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                    <span style={{ fontSize: 12, fontWeight: 600, color: "var(--ink-secondary)" }}>
                      Verification Code (OTP)
                    </span>
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="\d{4,8}"
                      className="input mono"
                      placeholder="123456"
                      value={code}
                      onChange={(e) => setCode(e.target.value.replace(/[^\d]/g, "").slice(0, 8))}
                      autoFocus
                      required
                    />
                  </label>

                  {errorMsg && <div className="banner bad">{errorMsg}</div>}

                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={busy}
                      onClick={() => {
                        setChallenge(null);
                        setCode("");
                        setErrorMsg("");
                      }}
                    >
                      Back
                    </button>
                    <button
                      type="submit"
                      className="btn btn-primary"
                      disabled={busy || code.trim().length < 4}
                    >
                      <Icon n="check" s={15} />
                      {busy ? "Verifying..." : "Verify & Unlock"}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
