# Role & Permission Matrix

This matrix was built from the routers in `routes/*.js` on branch `school-owned`. **The server enforces every row.** The frontend role checks in `public/core.js` only hide menu items and are never relied on.

Roles:
- `student`
- `teacher` (with optional permission flags: `create_exams`, `create_classes`, `import_students`, `export_data`)
- `admin`
- `admin + is_owner` ("owner")
- `support` (time-limited, read-only, every request audited)

Legend:
- ✅ allowed
- 🔒 allowed only on the caller's own records (the ownership check is named)
- 🟡 allowed with a permission flag
- ❌ refused (401, 403, or 404 so that existence is not revealed)

## Enforcement layers
1. **Router guard:** `A.requireAuth({ roles })` on the router or route. It requires a valid, unexpired session, `status='active'`, and a role in the list. It also requires the temporary password to have been changed, except for `/change-password`.
2. **Permission flag:** `A.requirePerm(flag)`, for teachers. Admins pass every flag check.
3. **Ownership in SQL:** for example, `WHERE id=? AND owner_id=?`. A row that belongs to someone else returns 404.
4. **Owner tier:** `guardTarget()` / `ownerOnly()` in `routes/admin.js`. Only owners act on admin or support accounts, roles, owner status and support access.
5. **Support allowlist:** `lib/support.js`. GET only, path regexes per scope, no CSV or PDF, expiry checked on every request.
6. **Database:** private `eagle` schema, the least-privilege `eagle_app` role, and RLS (defence in depth; see SEC-11).

## Matrix

| Area / endpoint group | Student | Teacher | Admin | Owner | Support (read / technical) | Anonymous |
|---|---|---|---|---|---|---|
| `GET /api/health`, `/api/settings`, `/api/setup/status` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `POST /api/setup/owner` (first owner, needs `SETUP_TOKEN`) | — | — | — | — | — | ✅ only while no owner exists, rate-limited |
| `POST /api/setup/claim` | ❌ | ❌ | ✅ + token | ✅ | ❌ | ❌ |
| `/api/auth/login`, OTP steps | ✅ | ✅ | ✅ | ✅ | ✅ (refused once expired) | ✅ |
| `/api/auth/me`, `logout`, `change-password` | ✅ | ✅ | ✅ | ✅ | ✅ | `me` → `user:null` |
| `/api/student/*` (exams, attempts, results, performance) | 🔒 assigned exams (`E.hasAccess`) and own attempts (`student_id=?`) | ❌ | ❌ | ❌ | ❌ | ❌ |
| `/api/exams/*` (author, publish, enrolment, roster CSV) | ❌ | 🔒 `owner_id=?`; 🟡 `create_exams`, `export_data` | ❌ (uses `/api/admin/exams`) | ❌ | ❌ | ❌ |
| `/api/questions/*` (question bank, CSV import/export) | ❌ | 🔒 `owner_id=?`; 🟡 `export_data` | ❌ | ❌ | ❌ | ❌ |
| `/api/images` POST | ❌ | ✅ (sniffed JPEG/PNG/GIF/WebP, ≤2 MB, no SVG) | ❌ | ❌ | ❌ | ❌ |
| `/api/images/:id` GET | 🔒 only if the student has an attempt on an exam using it | 🔒 owner | 🔒 owner | 🔒 owner | ❌ | ❌ |
| `/api/dashboard`, `/api/exams/:id/results`, grading, release, extend, accommodations | ❌ | 🔒 exam `owner_id=?`; 🟡 `export_data` for CSV/PDF | ❌ | ❌ | ❌ | ❌ |
| `/api/classes` list | 🔒 own classes | 🔒 member classes | ✅ | ✅ | ❌ | ❌ |
| `/api/classes/:id` read / edit | ❌ | 🔒 member of class; 🟡 `create_classes` / `import_students` / `export_data` | ✅ | ✅ | ❌ | ❌ |
| Add a teacher to a class | ❌ | ❌ | ✅ | ✅ | ❌ | ❌ |
| **Remove a teacher from a class** | ❌ | **✅ ← SEC-01, should be ❌** | ✅ | ✅ | ❌ | ❌ |
| Reset a class student's password | ❌ | 🔒 student member of a class the teacher belongs to | ✅ | ✅ | ❌ | ❌ |
| `/api/students` list, profile, export | ❌ | 🔒 students in the teacher's classes (`S.inScope`) | ✅ | ✅ | ❌ | ❌ |
| `/api/students/import/*` | ❌ | ❌ | ✅ | ✅ | ❌ | ❌ |
| `/api/insights` (teacher analytics) | ❌ | 🔒 own exams and classes; 🟡 `export_data` (PDF) | ❌ | ❌ | ❌ | ❌ |
| `/api/insights/students/:id` | ❌ | 🔒 in scope; only the teacher's own exams | ✅ | ✅ | ❌ | ❌ |
| `/api/academics` read | ❌ | ✅ | ✅ | ✅ | ❌ | ❌ |
| `/api/academics` years and subjects write | ❌ | ❌ | ✅ | ✅ | ❌ | ❌ |
| `/api/notifications` | 🔒 `user_id=?` | 🔒 | 🔒 | 🔒 | read and mark-read only | ❌ |
| Announcements: write | ❌ | ❌ | ✅ | ✅ | ❌ | ❌ |
| `/api/search` | 🔒 assigned exams | 🔒 own exams, questions, classes, in-scope students | ✅ all | ✅ | ❌ | ❌ |
| `/api/admin/*`: users (teacher and student targets), settings, audit, overview, exams oversight, health, db check | ❌ | ❌ | ✅ | ✅ | read: overview, users, audit (GET); technical: health, system (GET) | ❌ |
| `/api/admin/*`: create an admin; change roles; owner flag; act on admin or support accounts | ❌ | ❌ | ❌ (`owner_only`) | ✅ | ❌ | ❌ |
| `/api/admin/support` grant / revoke / activity | ❌ | ❌ | view list only | ✅ | ❌ | ❌ |
| Last active owner removal / demotion | ❌ | ❌ | ❌ | ❌ (DB trigger `guard_owner`) | ❌ | ❌ |

The exact support allowlist is the source of truth in `lib/support.js` (`TECHNICAL`, `READ`, `WRITE_OK`), and `tests/support-access.test.js` tests it.

## Student and teacher isolation (verified by existing tests)
- A student cannot read another student's attempt, result or PDF. `myAttempt` filters on `student_id`, and other students' records return 404 (`tests/api.test.js`, `tests/platform*.test.js`).
- A teacher cannot read, edit or grade another teacher's exams, questions or attempts. All lookups go through `owner_id=?` and return 404 (`tests/platform.test.js`).
- A teacher sees only students in their own classes (`S.inScope`, `tests/platform-v4.test.js`).
- A non-owner admin cannot act on admins, roles or support access (`tests/support-access.test.js`).

Phase 4 adds one consolidated RBAC test (`tests/security-rbac.test.js`) that walks this matrix role by role.
