# Change Log — Admin & Login Improvements

> Apply these changes **after** pulling the latest repo.
> All paths are relative to the repo root (`veh_dmg_detection/`).

---

## Summary of Changes

| # | What | Files Changed |
|---|------|--------------|
| 1 | Login page — User / Admin toggle slider | `frontend/src/app/features/auth/LoginPage.tsx` |
| 2 | Admin route security — server-side token verification on mount | `frontend/src/app/features/admin/AdminApp.tsx` |
| 3 | User Management — privacy fix + inline Add Admin panel with autocomplete | `frontend/src/app/features/admin/AdminUsersPage.tsx` |
| 4 | Seed default admin account in DB | Run one Python command (see below) |

---

## 1 — Seed the Default Admin Account

Run this **once** after pulling (idempotent — safe to run again):

```bash
cd veh_dmg_detection
source venv/bin/activate

python3 - << 'EOF'
import sys
sys.path.insert(0, '.')
from backend.app.db import SessionLocal, init_db
from backend.app.models import AdminUsers
from backend.app.auth import hash_password

init_db()
db = SessionLocal()

PHONE    = "0987654321"
PASSWORD = "admin"
NAME     = "Admin"

existing = db.query(AdminUsers).filter(AdminUsers.phone == PHONE).first()
if existing:
    existing.password_hash = hash_password(PASSWORD)
    existing.name = NAME
    db.commit()
    print("Admin already existed — password reset.")
else:
    admin = AdminUsers(name=NAME, phone=PHONE, password_hash=hash_password(PASSWORD))
    db.add(admin)
    db.commit()
    db.refresh(admin)
    print(f"Admin created — phone={PHONE}  password={PASSWORD}  id={admin.id}")

db.close()
EOF
```

Default admin credentials: Phone `0987654321` / Password `admin`

---

## 2 — File: LoginPage.tsx

**Path:** `frontend/src/app/features/auth/LoginPage.tsx`

**What changed:** Added a pill toggle (User Login / Admin Login). Admin mode calls POST /admin/login and redirects to /admin on success.

**Action:** REPLACE THE ENTIRE FILE with the content in `MIGRATION_FILES/LoginPage.tsx`

---

## 3 — File: AdminApp.tsx

**Path:** `frontend/src/app/features/admin/AdminApp.tsx`

**What changed:** Server-side token verification on mount. If token is invalid/missing, user is redirected to `/`.

### Change A — imports (around line 15)

OLD:
```
import { useState } from "react";
import { AdminAuthOut, adminLogout } from "./adminApi";
```

NEW:
```
import { useState, useEffect } from "react";
import { AdminAuthOut, adminLogout, adminMe } from "./adminApi";
```

### Change B — function opening

Find and REPLACE this block (the start of `export function AdminApp()`):

OLD:
```tsx
export function AdminApp() {
  const [page,          setPage]          = useState<AdminPage>(() =>
    localStorage.getItem("admin_token") ? "overview" : "login"
  );
  const [adminName,     setAdminName]     = useState(() => localStorage.getItem("admin_name") ?? "Admin");
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [returnPage,    setReturnPage]    = useState<AdminPage>("jobs");
```

NEW:
```tsx
export function AdminApp() {
  const [verifying, setVerifying]   = useState<boolean>(() => !!localStorage.getItem("admin_token"));
  const [page,          setPage]    = useState<AdminPage>(() =>
    localStorage.getItem("admin_token") ? "overview" : "login"
  );
  const [adminName,     setAdminName]     = useState(() => localStorage.getItem("admin_name") ?? "Admin");
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [returnPage,    setReturnPage]    = useState<AdminPage>("jobs");

  // Server-side token verification on every mount
  useEffect(() => {
    const token = localStorage.getItem("admin_token");
    if (!token) {
      setVerifying(false);
      setPage("login");
      return;
    }
    adminMe()
      .then((me) => {
        setAdminName(me.name ?? localStorage.getItem("admin_name") ?? "Admin");
        setPage("overview");
      })
      .catch(() => {
        localStorage.removeItem("admin_token");
        localStorage.removeItem("admin_name");
        window.location.href = "/";
      })
      .finally(() => setVerifying(false));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
```

### Change C — Add verifying spinner

Find the comment `// ── Auth gates` (or similar) and INSERT BEFORE it:

```tsx
  if (verifying) {
    return (
      <div style={{
        minHeight: "100vh", background: "#0a0a0a",
        display: "flex", alignItems: "center", justifyContent: "center",
        flexDirection: "column", gap: "14px",
        fontFamily: "'Inter', system-ui, sans-serif",
      }}>
        <div style={{
          width: "36px", height: "36px", borderRadius: "50%",
          border: "3px solid #2a2a2a", borderTopColor: "#d4a843",
          animation: "adminSpin 0.7s linear infinite",
        }} />
        <span style={{ fontSize: "13px", color: "#555", letterSpacing: "0.04em" }}>Verifying session...</span>
        <style>{`@keyframes adminSpin { to { transform: rotate(360deg); } }`}</style>
      </div>
    );
  }
```

---

## 4 — File: AdminUsersPage.tsx

**Path:** `frontend/src/app/features/admin/AdminUsersPage.tsx`

**What changed:**
1. Privacy — Removed name and phone columns from user table; shows only User ID (UUID hex, no PII)
2. Inline Add Admin panel — always-visible right side panel with phone + password
3. User autocomplete — phone field matches registered users; shows dropdown + confirmation pill
4. Avatar — uses first 2 chars of User ID instead of name initials
5. Search — searches by User ID only

**Action:** REPLACE THE ENTIRE FILE with the content in `MIGRATION_FILES/AdminUsersPage.tsx`

Key structural changes for reference:

### Imports
```diff
-import { Search, User, Users } from "lucide-react";
-import { listAdminUsers, getAdminUser, UserSummary, UserDetail } from "./adminApi";
+import { Search, Shield, User, Users, X } from "lucide-react";
+import { adminSignup, listAdminUsers, getAdminUser, UserSummary, UserDetail } from "./adminApi";
```

### Avatar
```diff
-function Avatar({ name, size = 36 }: { name: string; size?: number }) {
-  const initials = name.trim().split(" ").map((w) => w[0] ?? "").slice(0, 2).join("").toUpperCase() || "?";
+function Avatar({ id, size = 36 }: { id: string; size?: number }) {
+  const initials = (id ?? "?").slice(0, 2).toUpperCase();
```

### New state in AdminUsersPage
```tsx
const [adminPhone,      setAdminPhone]      = useState("");
const [adminPassword,   setAdminPassword]   = useState("");
const [adminBusy,       setAdminBusy]       = useState(false);
const [adminErr,        setAdminErr]        = useState("");
const [adminSuccess,    setAdminSuccess]    = useState("");
const [showSuggestions, setShowSuggestions] = useState(false);

const matchedUser = users.find(
  (u) => u.phone && adminPhone.replace(/\s/g, "") === u.phone.replace(/\s/g, "")
) ?? null;

const phoneSuggestions = adminPhone.replace(/\s/g, "").length >= 3
  ? users.filter((u) => u.phone && u.phone.replace(/\s/g, "").includes(adminPhone.replace(/\s/g, ""))).slice(0, 4)
  : [];
```

### Layout — two-column (when not in user detail)
```
[  User table (flex: 1)  ] | [ Add Admin panel (280px) ]
```

### User table headers
```diff
-["User", "Phone", "Joined", "Claims", "Vehicles", "Cost Exposure", "Actions"]
+["User ID", "Joined", "Claims", "Vehicles", "Cost Exposure", "Actions"]
```

### handleAddAdmin
```tsx
async function handleAddAdmin(e: React.FormEvent) {
  e.preventDefault();
  setAdminErr(""); setAdminSuccess("");
  const phone = adminPhone.replace(/\s/g, "").trim();
  if (!phone) return setAdminErr("Phone number is required.");
  if (adminPassword.length < 4) return setAdminErr("Password must be at least 4 characters.");
  setAdminBusy(true);
  try {
    await adminSignup(phone, phone, adminPassword);
    const label = matchedUser ? `User ${matchedUser.id.slice(0, 8)}...` : `+91 ${phone}`;
    setAdminSuccess(`Admin access granted to ${label}.`);
    setAdminPhone(""); setAdminPassword("");
  } catch (e: unknown) {
    setAdminErr(e instanceof Error ? e.message : "Failed to create admin account.");
  } finally {
    setAdminBusy(false);
  }
}
```

---

## 5 — Build & Verify

```bash
cd veh_dmg_detection/frontend
npm run build
# Expected: "built in X.XXs" with no errors
```

---

## Security Notes

| Threat | Mitigation |
|--------|-----------|
| Regular user navigates to /admin directly | AdminApp calls GET /admin/me on mount; 401 redirects to / |
| Forged/expired token in localStorage | Server rejects it, client clears and redirects |
| Admin creation without auth | POST /admin/signup requires valid Bearer token |
| PII in user table | Name and phone removed; only anonymous UUID shown |

---

## About User IDs

Generated in `backend/app/models.py`:

```python
import uuid
def _uuid() -> str:
    return uuid.uuid4().hex  # 32-char random hex — no personal info
```

---

## MIGRATION_FILES

The `MIGRATION_FILES/` directory (sibling of this file) contains the complete
replacement files ready to copy over:

```
MIGRATION_FILES/
  LoginPage.tsx          -> frontend/src/app/features/auth/LoginPage.tsx
  AdminApp.tsx           -> frontend/src/app/features/admin/AdminApp.tsx
  AdminUsersPage.tsx     -> frontend/src/app/features/admin/AdminUsersPage.tsx
```

Copy command:
```bash
cp MIGRATION_FILES/LoginPage.tsx      frontend/src/app/features/auth/LoginPage.tsx
cp MIGRATION_FILES/AdminApp.tsx       frontend/src/app/features/admin/AdminApp.tsx
cp MIGRATION_FILES/AdminUsersPage.tsx frontend/src/app/features/admin/AdminUsersPage.tsx
```
