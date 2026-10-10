# PaperVault Cloud: setup guide

You will connect three free services. Do the steps in order and keep a notes file open, because you will copy a few values along the way.

| Service | Job | Free allowance |
|---|---|---|
| Cloudflare R2 | stores the PDFs | 10 GB |
| Supabase | stores paper details (title, faculty, year...) | 500 MB database |
| Vercel | runs the website | free Hobby plan |

Screens change over time. If a button has moved, look for the same words nearby.

---

## Step 1. Cloudflare R2 (PDF storage)

1. Sign up at cloudflare.com and open the dashboard. Cloudflare may ask you to add a payment method before it enables R2. You are not charged while you stay inside the free 10 GB.
2. In the left menu choose **R2 Object Storage** and click **Create bucket**. Name it `papervault`. Leave it private (do not turn on public access).
3. Note your **Account ID** (shown on the R2 overview page). Save it as `R2_ACCOUNT_ID`.
4. On the R2 overview page choose **Manage API tokens** (or "API") and **Create API token**:
   - Permission: **Object Read & Write**
   - Apply to: only the `papervault` bucket
   - Create it, then copy the **Access Key ID** and **Secret Access Key** right away. The secret is shown once.
   - Save them as `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`.
5. Open the `papervault` bucket, go to **Settings > CORS Policy > Add** and paste this (add your real website address in step 4 below):

```json
[
  {
    "AllowedOrigins": ["http://localhost:3000"],
    "AllowedMethods": ["PUT"],
    "AllowedHeaders": ["*"],
    "MaxAgeSeconds": 3600
  }
]
```

## Step 2. Supabase (database)

1. Sign up at supabase.com and click **New project**. Name it `papervault`.
2. Choose a strong **database password** and save it. Pick the region closest to your users that is offered (Europe is usually closest to Uganda).
3. Wait for the project to finish setting up. Click the **Connect** button at the top, choose **Transaction pooler**, and copy the URI. Replace `[YOUR-PASSWORD]` in it with your password. Save it as `DATABASE_URL`.

You do not need to create any tables. The app creates them on first use.

## Step 3. Test it on your own computer (recommended)

1. Install Node.js 20 or newer from nodejs.org.
2. In the project folder, copy `.env.example` to a new file named `.env` and fill in every value. Generate `SESSION_SECRET` with:
   `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
3. Run:
   ```
   npm install
   npm run dev
   ```
4. Open http://localhost:3000, go to **Admin** in the footer, and log in with your `ADMIN_USERNAME` and `ADMIN_PASSWORD`.
5. Then open http://localhost:3000/api/health. You should see `{"database":"ok","storage":"ok"}`. If either says FAILED, see Troubleshooting below.
6. Upload a test PDF, approve it in Admin, then open it from Browse and download it.

## Step 4. Put it online with Vercel

1. Create a free account at github.com, make a new **private** repository, and upload the project folder to it (`.env` and `node_modules` are ignored automatically, so your secrets stay out).
2. Sign up at vercel.com with your GitHub account, click **Add New > Project**, and import the repository. Leave the build settings as they are.
3. Before clicking Deploy, open **Environment Variables** and add all of these (same names and values as your `.env`):
   `DATABASE_URL`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `SESSION_SECRET`
4. Click **Deploy**. When it finishes, copy your site address (it looks like `https://papervault-xxxx.vercel.app`).
5. **Go back to R2 and update the CORS policy**: add your Vercel address to `AllowedOrigins` (keep localhost if you still test locally):
   `["http://localhost:3000", "https://papervault-xxxx.vercel.app"]`
6. Optional speed-up: in Vercel, **Settings > Functions**, set the function region as close as possible to your Supabase region (for example Frankfurt if Supabase is in Europe), if the plan lets you choose.
7. On the live site, log in to Admin, open `/api/health`, then do the same test upload as in Step 3.

Whenever you change the code, push it to GitHub and Vercel redeploys on its own.

---

## Things to know

- **Supabase free pause:** free projects pause after about a week with no activity. If the site shows errors after a quiet period, open the Supabase dashboard and click **Restore**. Upgrading to Pro avoids this.
- **Storage:** with the 20 MB limit per file, 10 GB of R2 holds at least 500 papers even if every file were the maximum size. Real papers are far smaller.
- **Review queue cap:** if 300 uploads are waiting for review, new uploads pause until you approve or reject some. Change it with `MAX_PENDING`.
- **Custom domain:** you can add your own domain in Vercel under Settings > Domains. Remember to add it to the R2 CORS list too.
- **Costs:** check cloudflare.com, supabase.com and vercel.com for current pricing before you upgrade anything.

## Troubleshooting

| What you see | Likely cause |
|---|---|
| "Server setup is incomplete. Missing settings: ..." | Add the named environment variables (Vercel: Settings > Environment Variables, then redeploy). |
| `/api/health` says database FAILED | Wrong `DATABASE_URL`, wrong password, or the Supabase project is paused. Make sure you used the Transaction pooler URI. |
| `/api/health` says storage FAILED (AccessDenied or similar) | Wrong R2 keys, wrong account ID, wrong bucket name, or the token is not Object Read & Write on that bucket. |
| Upload says "Could not reach file storage" | The R2 CORS policy is missing your website address. Add it exactly, with `https://` and no trailing slash. |
| Upload says "The file could not be saved to storage" | Same CORS cause, or the upload link expired (it lasts 10 minutes). Try again. |
| Papers do not appear on the site | They are waiting for you. Log in to Admin and approve them. |
| You forgot the admin password | It is `ADMIN_PASSWORD` in your Vercel settings. Change it there and redeploy. |
