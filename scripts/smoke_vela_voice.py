#!/usr/bin/env python3
"""Exercise the real /m/desk entry point with synthetic voice and loopback HTTP only.

Install Playwright like the navigation smoke test. Run against a local Vite server:
  python scripts/smoke_vela_voice.py --origin http://127.0.0.1:5378
"""
import argparse
import base64
import json
import math
import struct
import time
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

THREAD = {"id": "vela-fixture", "title": "Fixture", "status": "open", "created_at": "", "updated_at": ""}
CAPS = {
    "enabled": True, "voice_enabled": True, "proactive_enabled": False, "paused": False,
    "pause_reason": None, "role": "BUYER", "has_push": False, "has_passkey": False,
}
USER = {
    "id": "fixture-user", "organization_id": "fixture-org", "role": "BUYER",
    "email": "vela-fixture@example.invalid", "must_change_password": False,
}


def encoded_json(value):
    return base64.urlsafe_b64encode(json.dumps(value).encode()).rstrip(b"=").decode()


def message(kind, **payload):
    return json.dumps({"type": kind, **payload})


def pcm(amplitude, seconds):
    # 24 kHz signed mono PCM, a synthetic signal that contains no recording or customer data.
    samples = [int(amplitude * 32767 * math.sin(2 * math.pi * 190 * i / 24000))
               for i in range(int(24000 * seconds))]
    return struct.pack(f"<{len(samples)}h", *samples)


def geometry(page):
    panel = page.get_by_test_id("voice-call-bar").bounding_box()
    composer = page.get_by_role("textbox", name="Message").bounding_box()
    return tuple(round(x, 2) for x in (panel["y"], panel["height"], composer["y"], composer["height"]))


def run(browser, origin, width, reduced):
    context = browser.new_context(viewport={"width": width, "height": 800}, locale="en-US",
                                  reduced_motion="reduce" if reduced else "no-preference",
                                  service_workers="block")
    context.grant_permissions(["microphone"], origin=origin)
    context.add_init_script("""
        window.fixtureMicCalls = 0;
        const fixtureDevice = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = (...args) => {
            window.fixtureMicCalls += 1;
            if (window.fixtureDenyMicrophone) {
                return Promise.reject(new DOMException('Fixture refused permission', 'NotAllowedError'));
            }
            return fixtureDevice(...args);
        };
    """)
    api_calls = []
    sockets = []
    client_messages = []
    responses = {
        "/api/auth/me": USER,
        "/api/desk/capabilities": CAPS,
        "/api/desk/threads": {"threads": [THREAD]},
        "/api/desk/threads/vela-fixture/events": {"thread": THREAD, "events": []},
        "/api/desk/auth/stream-token": {"stream_token": "fixture-only"},
    }

    def http(route):
        url = urlsplit(route.request.url)
        if f"{url.scheme}://{url.netloc}" != origin:
            route.abort()  # No fonts, analytics, market, telemetry or provider calls leave localhost.
        elif not url.path.startswith("/api/"):
            route.continue_()
        else:
            api_calls.append((route.request.method, url.path))
            if url.path == "/api/desk/voice/ticket" and route.request.method == "POST":
                assert route.request.post_data_json == {"mode": "call", "thread_id": THREAD["id"]}
                route.fulfill(json={"ticket": "fixture-voice-ticket", "expires_at": "2099-01-01T00:00:00Z"})
            elif route.request.method == "GET" and url.path in responses:
                route.fulfill(json=responses[url.path])
            else:
                route.fulfill(status=404, json={"fixture": "not served"})

    def ws(socket):
        assert "mode=call" in socket.url and "ticket=fixture-voice-ticket" in socket.url
        sockets.append(socket)
        socket.on_message(lambda data: client_messages.append(data) if isinstance(data, str) else None)

    context.route("**/*", http)
    context.route_web_socket("**/api/desk/voice/ws?*", ws)
    page = context.new_page()
    page.set_default_timeout(15000)
    token = f'{encoded_json({"alg": "none"})}.{encoded_json({"exp": int(time.time()) + 3600})}.fixture'
    try:
        page.goto(f"{origin}/m/desk?token={token}", wait_until="domcontentloaded")
        page.get_by_role("button", name="Essential only").click()
        panel = page.get_by_test_id("voice-call-bar")
        status = panel.get_by_role("status")
        edge = panel.locator(".vela-voice__edge")
        launcher = page.get_by_role("button", name="Start a voice call with Vela")
        expect(status.get_by_text("Voice off", exact=True)).to_be_visible()
        expect(page.get_by_role("heading", name="Verdaxis Desk")).to_be_visible()
        assert page.evaluate("window.fixtureMicCalls") == 0
        original_geometry = geometry(page)
        launcher.focus()
        launcher.press("Enter")
        expect(panel).to_be_focused()
        expect(status.get_by_text("Connecting…", exact=True)).to_be_visible()
        page.wait_for_function(
            'document.querySelector("[data-testid=voice-call-bar]").dataset.mic === "on"'
        )
        # No native voice service is contacted; Playwright owns the server-side end of the socket.
        page.wait_for_timeout(100)
        assert len(sockets) == 1
        socket = sockets[0]
        socket.send(message("state", state="listening"))
        expect(panel).to_have_attribute("data-presence", "listening")
        expect(status.get_by_text("Mic on", exact=True)).to_be_visible()
        assert geometry(page) == original_geometry
        assert edge.evaluate("(edge) => edge.style.getPropertyValue('--vela-level')") == ""

        socket.send(message("state", state="speaking"))
        expect(status.get_by_text("Working…", exact=True)).to_be_visible()
        socket.send(message("transcript_out", text="An illustrative recommendation. " * 40, final=True))
        socket.send(pcm(0.65, 3.0))
        socket.send(message("state", state="listening"))  # server turn finishes before the speaker does
        expect(status.get_by_text("Speaking", exact=True)).to_be_visible()
        assert geometry(page) == original_geometry
        if reduced:
            assert edge.evaluate("(edge) => getComputedStyle(edge).transitionDuration") == "0s"
            assert edge.evaluate("(edge) => edge.style.getPropertyValue('--vela-level')") == ""
            assert edge.evaluate("(edge) => getComputedStyle(edge).opacity") == "0.55"
        else:
            page.wait_for_function(
                'Number(document.querySelector(".vela-voice__edge").style.getPropertyValue("--vela-level")) > 0.25'
            )
        mute = panel.get_by_role("button", name="Mute the microphone")
        mute.click()
        expect(mute).to_have_attribute("aria-pressed", "true")
        expect(status.get_by_text("Mic muted", exact=True)).to_be_visible()
        expect(panel).to_have_attribute("data-presence", "speaking")

        socket.send(message("barge_in"))
        expect(panel).to_have_attribute("data-presence", "ready")
        page.wait_for_function('getComputedStyle(document.querySelector(".vela-voice__edge")).opacity === "0"')
        assert edge.evaluate("(edge) => edge.style.getPropertyValue('--vela-level')") == ""
        assert geometry(page) == original_geometry
        end = panel.get_by_role("button", name="End call")
        end.focus()
        end.click()
        expect(launcher).to_be_focused()
        expect(status.get_by_text("Voice off", exact=True)).to_be_visible()
        assert geometry(page) == original_geometry
        assert page.evaluate("window.fixtureMicCalls") == 1
        assert {"type": "hangup"} in [json.loads(x) for x in client_messages]

        page.evaluate("window.fixtureDenyMicrophone = true")
        launcher.click()
        expect(panel.get_by_role("alert")).to_contain_text("Allow microphone access")
        expect(status.get_by_text("Mic off", exact=True)).to_be_visible()
        assert geometry(page) == original_geometry
        assert len(sockets) == 1
        panel.get_by_role("button", name="Dismiss").click()
        expect(status.get_by_text("Voice off", exact=True)).to_be_visible()
        expect(launcher).to_be_focused()
        assert not [call for call in api_calls if call[0] != "GET" and call[1] != "/api/desk/voice/ticket"]
        bounds = panel.bounding_box()
        assert bounds["x"] >= 0 and bounds["x"] + bounds["width"] <= width
        assert panel.evaluate("(node) => node.scrollWidth <= node.clientWidth"), panel.evaluate("""
            (node) => ({
                panel: [node.scrollWidth, node.clientWidth],
                document: [document.body.scrollWidth, innerWidth],
            })
        """)
        for short_width, short_height in ((375, 553), (667, 375), (844, 390)):
            page.set_viewport_size({"width": short_width, "height": short_height})
            send = page.get_by_role("button", name="Send").bounding_box()
            nav = page.get_by_role("navigation", name="Desk sections").bounding_box()
            assert panel.bounding_box()["height"] < 50, "the idle panel must give its room to the conversation"
            assert send["y"] + send["height"] <= nav["y"], f"tabs cover Send at {short_width}x{short_height}"
            # An open call has one fixed height here too: End call must not move as the words arrive.
            page.evaluate("window.fixtureDenyMicrophone = false")
            launcher.click()
            page.wait_for_function(
                'document.querySelector("[data-testid=voice-call-bar]").dataset.mic === "on"'
            )
            page.wait_for_timeout(100)
            sockets[-1].send(message("state", state="listening"))
            before = (geometry(page), end.bounding_box())
            sockets[-1].send(message("transcript_in", text="Buy 500 MT of B30 in Singapore", final=True))
            sockets[-1].send(message("transcript_out", text="An illustrative recommendation. " * 10, final=True))
            expect(panel.locator(".vela-voice__reply")).to_be_visible()
            assert (geometry(page), end.bounding_box()) == before, f"the call moved at {short_width}x{short_height}"
            reply = panel.locator(".vela-voice__reply").bounding_box()
            box = panel.locator(".vela-voice__transcript").bounding_box()
            assert reply["y"] + reply["height"] <= box["y"] + box["height"] + 1, "the reply is cut without an ellipsis"
            send = page.get_by_role("button", name="Send").bounding_box()
            assert send["y"] + send["height"] <= nav["y"], f"tabs cover Send in a call at {short_width}x{short_height}"
            end.click()
            expect(status.get_by_text("Voice off", exact=True)).to_be_visible()
        print(f"Passed /m/desk at {width}px, reduced-motion={reduced}: auth fixture, browser audio and permissions, unchanged geometry.")
    finally:
        context.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--origin", default="http://127.0.0.1:5378")
    parser.add_argument("--chromium", default="/usr/bin/chromium")
    args = parser.parse_args()
    parsed = urlsplit(args.origin)
    if parsed.scheme != "http" or parsed.hostname not in {"localhost", "127.0.0.1"} or parsed.path not in {"", "/"}:
        parser.error("--origin must be a local HTTP origin")
    expect.set_options(timeout=12000)
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=args.chromium,
                                    args=["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
                                          "--mute-audio", "--no-sandbox"])
        try:
            run(browser, args.origin.rstrip("/"), 320, False)
            run(browser, args.origin.rstrip("/"), 1024, True)
        finally:
            browser.close()


if __name__ == "__main__":
    main()
