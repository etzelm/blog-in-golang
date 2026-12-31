import { test, expect } from "./fixtures.js";

async function sum(page) {
  const label = await page.locator("label[for=cRobotNum]").textContent();
  const m = /(\d+)\s*\+\s*(\d+)\s*=/.exec(label);
  expect(m, `captcha label: ${label}`).not.toBeNull();
  return Number(m[1]) + Number(m[2]);
}

async function fill(page, { name = "Jane Doe", email = "jane@example.com", number }) {
  await page.locator("#cName").fill(name);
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

  test("a wrong field is marked for screen readers as it is for the eye, and unmarked when it is right", async ({ page }) => {
    await page.goto("/contact");
    const marked = () => page.locator("#contactForm [aria-invalid=true]").evaluateAll((els) => els.map((e) => e.name));
    expect(await marked()).toEqual([]);
    await page.locator("#cEmail").fill("not-an-email");
    await page.locator("#cMessage").focus();
    await expect(page.locator("#cEmail-error")).toBeVisible();
    expect(await marked()).toEqual(["email"]);
    await page.locator("#submit").click();
    expect(await marked()).toEqual(["name", "email", "message", "number", "robot"]);
    await fill(page, { number: await sum(page) });
    expect(await marked()).toEqual([]);
  });

  test("a name is taken as its owner writes it, and markup is not", async ({ page }) => {
    const posts = [];
    page.on("request", (r) => r.method() === "POST" && posts.push(r.url()));
    await page.goto("/contact");
    const ok = async (name) => { await page.locator("#cName").fill(name); return page.locator("#cName").evaluate((e) => e.checkValidity()); };
    for (const name of ["Jane Doe", "Anne-Marie", "José", "O'Brien", "O’Brien", "李雷", "J. Doe"]) expect(await ok(name), name).toBe(true);
    for (const name of ["<b>Jane</b>", "Jane & Joe", "a=b", "...", " "]) expect(await ok(name), name).toBe(false);
    await fill(page, { name: "<b>Jane</b>", number: await sum(page) });
    await page.locator("#submit").click();
    await expect(page.locator("#cName-error")).toHaveText("Use letters, numbers, spaces, hyphens, apostrophes and periods only.");
    await expect(page.locator("#cName-error")).toBeVisible();
    expect(posts).toEqual([]);
  });

  test("a long email address is not cut off", async ({ page }) => {
    await page.goto("/contact");
    const box = page.locator("#cEmail");
    // 254 characters is the longest address that mail can carry
    const longest = `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(57)}.com`;
    expect(longest).toHaveLength(254);
    for (const address of ["firstname.lastname@engineering.example-company.com", longest]) {
      await box.fill("");
      await box.pressSequentially(address);
      await expect(box).toHaveValue(address);
      expect(await box.evaluate((e) => e.checkValidity()), address).toBe(true);
    }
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
    await fill(page, { name: "José O'Brien", number: answer });
    await page.locator("#submit").click();
    await expect(page.getByRole("heading", { name: "Stub response" })).toBeVisible();

    expect(posted, "the POST was intercepted").not.toBeNull();
    expect(posted.type).toContain("application/x-www-form-urlencoded");
    const form = new URLSearchParams(posted.body);
    expect(form.get("name")).toBe("José O'Brien");
    expect(form.get("email")).toBe("jane@example.com");
    expect(form.get("message")).toBe("Hello from the e2e suite.");
    expect(form.get("number")).toBe(String(answer));
    expect(form.get("robot")).toBe("1");
  });
});
