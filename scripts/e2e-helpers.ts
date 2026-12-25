/** Shared Playwright helpers for the browser E2E scripts. */
import type { Page } from "playwright";

export const E2E_USERNAME = process.env.E2E_SUPER_ADMIN_USERNAME ?? "owner";

/** E2E passwords must be supplied explicitly; no hardcoded fallback is allowed. */
export function requireE2ePassword(): string {
  const password = process.env.E2E_SUPER_ADMIN_PASSWORD;
  if (!password) {
    throw new Error("Refusing E2E script: set E2E_SUPER_ADMIN_PASSWORD explicitly.");
  }
  return password;
}

/**
 * Signs in through the real login UI using the current professional-identity
 * form (username/email field + password field), then waits for the dashboard.
 */
export async function loginViaUi(page: Page, base: string): Promise<void> {
  await page.goto(base, { waitUntil: "networkidle", timeout: 30000 });
  await page.locator("#login-identifier").waitFor({ timeout: 10000 });
  await page.locator("#login-identifier").fill(E2E_USERNAME);
  await page.locator("#login-password").fill(requireE2ePassword());
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForFunction(() => document.body.innerText.length > 300, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(1500);
}
