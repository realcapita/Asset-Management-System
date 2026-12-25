# Real Capita IMS — User Manual

This manual explains daily use of the system in simple steps.

## 1. Signing in

- Open the system's address in Chrome, Edge or Firefox.
- Type your **username or email** and your **password**, then **Sign in**.
- A new account first gets a temporary password. At the first sign-in the
  system asks you to choose your own password (at least 8 characters).
- After 5 wrong passwords the account is locked for 10 minutes.
- **Sign out** is at the bottom of the left menu. Always sign out on a shared computer.

## 2. Very first start (only once)

The first time the system opens, it shows **Set up your company**:

1. Fill in the company name, your full name, a username, your email and a password.
2. Type the **setup code** given by the person who installed the server.
3. Press **Create administrator**.

You are now the **Super Admin**. The 9 group companies are already created
with their office types and designations. After this, the setup screen never
appears again.

## 3. Roles: who can do what

| Role | Can do |
|---|---|
| Super Admin | Everything, including users, backups and settings |
| Sub Admin | Most daily work and approvals |
| Manager | Daily stock and asset work |
| Receptionist | Basic daily work only; no users, audit log or backups |

Add people in **Users & Access**: full name, role, username, email and a
temporary password. Give them the temporary password personally. You can
deactivate an account at any time; the last active Super Admin cannot be
deactivated.

## 4. Organization (offices and companies)

Menu **Organization**.

- The list shows each office with its code, type and number of designations.
- **Add Office**:
  - Pick the company in **Office Name**. Its **Office Type** and
    **designations** fill in automatically.
  - Give a **Unique Code** (for example `RCHL-BAN` for a Banani office).
    Two offices can never have the same code.
  - New designations can be typed in **Add designations**, one per line.
    They are added once to that company.
  - For a company that is not in the list choose **+ Add new company…**,
    then type its name, its office type (or a new type) and its designations.
- **Edit** changes an office's name, code, type or location.
- Use the search box and the office type filter to find offices.

## 5. Employees

Menu **Employees**.

- **Add Employee**: choose the **Company** first, then a **Designation** of
  that company. Each employee has an Employee ID.
- **Edit** to correct details. Changing the company clears the designation,
  so a valid one is chosen again.
- **Transfer** moves an employee to another company or designation; the
  history is kept.
- **Clearance** is used when someone leaves: it shows anything the person
  still holds (stock or assets) before the clearance is finished.
- Search works with English and Bangla names. Filter by company.

## 6. Asset Register

Menu **Asset Register**.

- **Register asset**: name, category, value of one unit and the number of
  items. Each item needs its own **Asset Code** (for example `LAP-0001`).
  The system suggests the next free codes. A code that is already used is
  shown in red and cannot be saved.
- Open an asset to **assign** it to a person or office, **transfer** it,
  **return** it to the store, change its **condition**, or **delete** it
  (a reason is required; the record stays in the audit log).
- Search by asset code, name or holder.

## 7. Inventory

Menu **Inventory**, with these tabs:

| Tab | Use it to |
|---|---|
| Overview | See stock value, low stock and recent work |
| Products | Add products, set the minimum stock level and opening stock |
| Receiving | Record goods received from a vendor (attach the challan) |
| Distribution | Issue stock to an office, employee or client |
| Returns | Take back stock and inspect it |
| Vendors / Clients | Keep supplier and client details |
| Stock History | Every stock movement with the running balance |
| Stock Take | Count the store and correct differences (adjustment) |
| Reports | Ready-made reports |

- When a product reaches its minimum level, a **stock alert** appears in the
  menu badge and on the dashboard.
- Some actions (for example adjustments) may need approval; they appear in
  **Approvals** for a Sub Admin or Super Admin.

## 8. Attachments

You can attach images (PNG, JPG, WebP) and PDF files, up to 5 MB each. Other
file types, or files that pretend to be images, are refused.

## 9. Excel and PDF

Most lists have an **Excel / PDF** button at the top right:

- **Excel** downloads an `.xlsx` file with the same rows and columns as the screen.
- **PDF** opens the print window; choose **Save as PDF**. Bangla text is
  printed correctly.

## 10. Dashboard, search and audit log

- **Dashboard** shows the main numbers (stock value, assets, employees, alerts).
- Press **Ctrl + K** (or the search box at the top) to find products,
  assets, employees or offices quickly.
- **Audit Log** (Super Admin) lists who did what and when.

## 11. When two people save at the same time

If someone else saved a moment before you, the system shows
**"Someone else saved first. The latest data was loaded. Please repeat your
last action."** Nothing is lost: check the screen and do your last step again.

If the internet connection drops while saving, you see **"Server not
reachable"** and nothing is saved. Try again when the connection is back.

## 12. Backups

- The server makes a full backup every night (database and attachments); see
  DEPLOYMENT.md.
- A Super Admin can also press **Download Backup** in **Backup & Settings** to
  keep a copy on their own computer. Keep it somewhere safe: it contains all data.
- **Restore from file** replaces ALL current data with the backup. Use it only
  when you really need to go back.

## 13. Demo copy for practice

On the computer where the project is installed, `npm run demo` starts a
separate practice copy at http://localhost:3200 with its own empty database.
The setup code for it is in the file `data/demo-setup-code.txt`. Anything done
there never touches the real data. `npm run demo:reset` empties it again.

## 14. Help

- Forgot your password: ask the Super Admin to set a new temporary password
  in **Users & Access**.
- The page shows an error or does not load: refresh the page. If it stays,
  tell the person who manages the server (they can look at the logs).
