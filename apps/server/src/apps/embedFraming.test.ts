import { expect, it } from "@effect/vitest";
import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { HttpRouter, HttpServer, HttpServerResponse } from "effect/http";
import { chromium, type Page } from "playwright-core";

import * as ServerConfig from "../config.ts";
import * as ServerHttp from "../http.ts";
import { AppRegistryService } from "./services.ts";
import { makeAppStatus } from "./testing/appStatusFixture.ts";

const originOf = (server: HttpServer.HttpServer["Service"]) =>
  Effect.gen(function* () {
    if (server.address._tag === "UnixPathAddress") {
      return yield* Effect.die("expected a TCP address");
    }
    return `http://127.0.0.1:${server.address.port}`;
  });

/** Another app's page: it frames whatever URL its `src` query names. */
const serveHostPage = Effect.gen(function* () {
  const services = yield* Layer.build(
    HttpRouter.serve(
      HttpRouter.add("GET", "/host", (request) => {
        const src = new URL(request.url, "http://host.test").searchParams.get("src") ?? "";
        return Effect.succeed(HttpServerResponse.html(`<iframe src="${encodeURI(src)}"></iframe>`));
      }),
      { disableListenLog: true, disableLogger: true },
    ).pipe(Layer.provideMerge(NodeHttpServer.layerTest)),
  );
  return yield* originOf(Context.get(services, HttpServer.HttpServer));
});

/** What a person sees in the frame, or null when the browser refused to show the page. */
const framedText = (page: Page, host: string, src: string) =>
  Effect.promise(async () => {
    await page.goto(`${host}/host?src=${encodeURIComponent(src)}`, { waitUntil: "load" });
    const frame = await (await page.waitForSelector("iframe")).contentFrame();
    if (frame === null) throw new Error("The host page has no frame.");
    if (frame.url().startsWith("chrome-error:")) return null;
    expect(frame.url()).toBe(src);
    return (await frame.textContent("body"))?.trim() ?? "";
  });

it.live("a browser shows an embed inside a granted app's page and nowhere else", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig.ServerConfig;
    const staticDir = yield* fs.makeTempDirectoryScoped({ prefix: "lecturn-embed-frame-" });
    yield* fs.writeFileString(path.join(staticDir, "index.html"), "<body>Lecturn</body>");

    const granted = yield* serveHostPage;
    const stranger = yield* serveHostPage;
    let state: "granted" | "revoked" = "granted";
    const services = yield* Layer.build(
      HttpRouter.serve(ServerHttp.layerStaticAndDevRoute, {
        disableListenLog: true,
        disableLogger: true,
      }).pipe(
        Layer.provide(
          Layer.mock(AppRegistryService)({
            list: Effect.sync(() => [
              makeAppStatus({ appId: "dev.example.granted", state, embedOrigins: [granted] }),
            ]),
          }),
        ),
        Layer.provide(NodeHttpPlatform.layer),
        Layer.provide(ServerConfig.layer({ ...config, staticDir })),
        Layer.provideMerge(NodeHttpServer.layerTest),
      ),
    );
    const lecturn = yield* originOf(Context.get(services, HttpServer.HttpServer));
    const browser = yield* Effect.acquireRelease(
      Effect.promise(() => chromium.launch({ headless: true })),
      (opened) => Effect.promise(() => opened.close()),
    );
    const page = yield* Effect.promise(() => browser.newPage());
    const embed = `${lecturn}/embed/env-1/project-1`;

    expect(yield* framedText(page, granted, embed)).toBe("Lecturn");
    expect(yield* framedText(page, stranger, embed)).toBeNull();
    // A grant covers embeds only, never the app a person is signed in to.
    expect(yield* framedText(page, granted, `${lecturn}/`)).toBeNull();

    state = "revoked";
    expect(yield* framedText(page, granted, embed)).toBeNull();
  }).pipe(
    Effect.scoped,
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "lecturn-embed-frame-config-" }).pipe(
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  ),
);
