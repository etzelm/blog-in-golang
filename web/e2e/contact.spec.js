import { test, expect } from "./fixtures.js";

async function sum(page) {
  const label = await page.locator("label[for=cRobotNum]").textContent();
  const m = /(\d+)\s*\+\s*(\d+)\s*=/.exec(label);
  expect(m, `captcha label: ${label}`).not.toBeNull();
  return Number(m[1]) + Number(m[2]);
}

async function fill(page, { email = "jane@example.com", number }) {
  await page.locator("#cName").fill("Jane Doe");
  await page.locator("#cEmail").fill(email);
  await page.locator("#cMessage").fill("Hello from the e2e suite.");
  await page.locator("#cRobotNum").fill(String(number));
  await page.locator(".check input[name=robot]").check();
}

test.describe("contact form", () => {
  test("the page renders the form and a captcha question @smoke", async ({ page }) => {
    await page.goto("/contact");
    await expect(page.locator("h1")).toHaveText("Please Get In Touch.");
    await expect(page.locator("form#contactForm")).toBeVisible();
    expect(await sum(page)).toBeGreaterThanOrEqual(2);
  });

  test("an invalid email shows the inline error and does not submit", async ({ page }) => {
    const posts = [];
    page.on("request", (r) => r.method() === "POST" && posts.push(r.url()));
    await page.goto("/contact");
    await expect(page.locator("#cEmail-error")).toBeHidden();
    await fill(page, { email: "not-an-email", number: await sum(page) });
    await page.locator("#submit").click();
    await expect(page.locator("#cEmail-error")).toBeVisible();
    await expect(page.locator("#cEmail-error")).toHaveText("Enter a valid email address.");
    await expect(page).toHaveURL(/\/contact$/);
    expect(posts).toEqual([]);
  });

  test("a wrong captcha reaches the server and gets the 401 page", async ({ page, allowFailure }) => {
    allowFailure("/contact");
    await page.goto("/contact");
    await fill(page, { number: (await sum(page)) + 1 });
    const [res] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/contact"),
      page.locator("#submit").click(),
    ]);
    expect(res.status()).toBe(401);
    await expect(page.getByText("Don't be a robot please!")).toBeVisible();
    await expect(page.locator("h1")).toHaveText("Uh oh, something went wrong!");
  });

  test("a correct captcha posts the form (intercepted, never stored)", async ({ page }) => {
    let posted = null;
    await page.route(
      (url) => url.pathname === "/contact",
      async (route) => {
        const req = route.request();
        if (req.method() !== "POST") return route.fallback();
        posted = { body: req.postData(), type: await req.headerValue("content-type") };
        return route.fulfill({
          status: 200,
          contentType: "text/html; charset=utf-8",
          body: "<!doctype html><html lang=en><head><title>Stub</title></head><body><main><h1>Stub response</h1></main></body></html>",
        });
      },
    );
    await page.goto("/contact");
    const answer = await sum(page);
    await fill(page, { number: answer });
    await page.locator("#submit").click();
    await expect(page.getByRole("heading", { name: "Stub response" })).toBeVisible();

    expect(posted, "the POST was intercepted").not.toBeNull();
    expect(posted.type).toContain("application/x-www-form-urlencoded");
    const form = new URLSearchParams(posted.body);
    expect(form.get("name")).toBe("Jane Doe");
    expect(form.get("email")).toBe("jane@example.com");
    expect(form.get("message")).toBe("Hello from the e2e suite.");
    expect(form.get("number")).toBe(String(answer));
    expect(form.get("robot")).toBe("1");
  });
});
