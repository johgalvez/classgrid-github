# ClassGrid on GitHub Pages, with Google sign-in through Supabase

People sign in with Google; the schedule is shared through Supabase with live updates.
GitHub Pages publishes these files exactly as they are — no build step.

```
index.html              Google sign-in page (the site's front door)
app.html                loads ClassGrid (src/classgrid.html) and connects it to Supabase
members.html            owner's member list: viewer / editor / owner
classgrid-supabase.js   the connection between ClassGrid and Supabase
supabase-config.js      ← your Supabase URL and key
src/classgrid.html      ← your ClassGrid page
supabase/schema.sql     run once in Supabase
```

Site address: `https://YOUR-GITHUB-USERNAME.github.io/REPO-NAME/`
(for example `https://johgalvez.github.io/classgrid-github/`)

---

## 1. Supabase

1. supabase.com → **Start your project** → sign in → **New project**: name `classgrid`, set a database
   password, Region **Southeast Asia (Singapore)** → **Create new project**. Wait 1–2 minutes.
2. **Project URL.** Look at the browser's address bar: `supabase.com/dashboard/project/abcdefghijklmnopqrst`.
   The code after `/project/` is your **project ref**; the URL is `https://abcdefghijklmnopqrst.supabase.co`.
3. **Publishable key.** Left sidebar ⚙ **Project Settings → API Keys** → copy the **Publishable key**
   (`sb_publishable_…`; click **Create new API keys** if empty). Older projects: **Legacy API keys → anon public**.
4. **Tables.** **SQL Editor → + New query** → paste all of `supabase/schema.sql` → **Run**
   ("Success. No rows returned"). **Table Editor** should now show `cg_docs`, `cg_members`, `cg_config`.
5. Optional, school accounts only: new query →
   `update public.cg_config set value = 'yourschool.edu.ph' where key = 'allowed_domain';`

## 2. Google sign-in

1. console.cloud.google.com → project picker → **New project** `ClassGrid` → select it.
2. Search **Google Auth Platform** (older: APIs & Services → OAuth consent screen) → **Get started**:
   app name `ClassGrid`, your email, Audience **External** → **Create**.
3. **Audience**: while in *Testing*, add your Gmail as a test user. Later click **Publish app** so anyone can sign in.
4. **Clients → + Create client** → **Web application**:
   - Authorized JavaScript origins: `https://YOUR-GITHUB-USERNAME.github.io`
   - Authorized redirect URIs: `https://YOUR-PROJECT-REF.supabase.co/auth/v1/callback`
   - **Create** → copy **Client ID** and **Client secret**.
5. Supabase → **Authentication → Sign In / Providers → Google** → enable → paste both → **Save**.
6. Supabase → **Authentication → URL Configuration**:
   - Site URL: `https://YOUR-GITHUB-USERNAME.github.io/REPO-NAME/`
   - Redirect URLs → Add URL: `https://YOUR-GITHUB-USERNAME.github.io/REPO-NAME/**`

## 3. GitHub

1. Edit `supabase-config.js`: put in your URL and publishable key.
2. Upload everything in this folder to the **top level** of your repository (index.html must not be inside a folder).
3. Upload your ClassGrid page into `src`, named `classgrid.html`.
4. **Settings → Pages → Source: Deploy from a branch**, Branch **main**, folder **/ (root)** → Save.
5. Wait about a minute (Actions tab: "pages build and deployment" turns green).

## 4. Check
1. `…/REPO-NAME/supabase-config.js` shows your real URL and key.
2. `…/REPO-NAME/src/classgrid.html` opens ClassGrid on its own.
3. `…/REPO-NAME/` → **Ctrl+Shift+R** → **Continue with Google**. The first account becomes the owner.
4. Others join as viewers; the owner opens **Manage members** (bottom of the ClassGrid sidebar) to make editors,
   then sets each person's scope in ClassGrid **Settings → Users and roles**.

## If something goes wrong
| You see | Fix |
|---|---|
| "Supabase isn't set up yet" | `supabase-config.js` still has placeholders — edit and commit it |
| "redirect_uri_mismatch" | Google redirect URI must be exactly `https://REF.supabase.co/auth/v1/callback` |
| "Access blocked … not completed verification" | Google Auth Platform → Audience: add test user or Publish app |
| After Google you land on the wrong page | Supabase URL Configuration: Site URL and `…/REPO-NAME/**` |
| "the database isn't ready" | run `supabase/schema.sql` again |
| "Could not load ClassGrid … not found" | upload your page as `src/classgrid.html` |

Notes: the Ask ClassGrid assistant only works inside Claude, so it's hidden here. You can remove ClassGrid's
built-in username/password accounts under Settings → Sign-in accounts.
