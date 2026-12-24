---
description: Check the running app and its build for data that reaches the browser without being meant to
argument-hint: "[build-dir]"
---

Check this project with evershield.

1. If the app's dev server is running (or the user agrees to start it), run
   `npx evershield check`. If the app has plans and no sign-ins are saved yet,
   tell the user they can run `npx evershield login free` and
   `npx evershield login pro` themselves, then check again.
2. Find the build output directory. Use `$ARGUMENTS` if given; otherwise
   detect it from the framework (`.next` for Next.js, `dist` for Vite/Astro,
   `build` for SvelteKit/CRA, `.output/public` for Nuxt).
3. If it does not exist or is stale, run the project's build script.
4. Run `npx evershield scan <build-dir>`. If `evershield.config.json` has an
   `audit` block, ask before running `npx evershield audit`, since it sends
   real requests.
5. Report the findings grouped by severity. For each one, point to the
   source that produced it and propose a fix at the source. Do not add
   `ignore` entries unless the user confirms the match is safe, and always
   include a reason.
6. If the project has no `.github/workflows/evershield.yml`, offer
   `npx evershield init`.
