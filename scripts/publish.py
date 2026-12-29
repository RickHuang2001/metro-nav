#!/usr/bin/env python3
"""Publish app/ to the gh-pages branch (GitHub Pages).

  python3 scripts/publish.py ["commit message"]

A checkout of the gh-pages branch is kept next to the project
(<project>/../metro-nav-pages, override with METRONAV_PAGES_DIR); app/ is
mirrored into it and pushed.  The project itself lives on `main`.
"""
import os
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "app")
DST = os.environ.get("METRONAV_PAGES_DIR") or os.path.join(os.path.dirname(ROOT), "metro-nav-pages")
SKIP = {".git", "package.json"}


def git(*args, cwd=None, check=True, env=None):
    return subprocess.run(["git", *args], cwd=cwd or DST, check=check, text=True,
                          capture_output=True, env=env)


def gh_token():
    gh = shutil.which("gh") or os.path.join(os.environ.get("LOCALAPPDATA", ""), "gh-cli", "bin", "gh.exe")
    return subprocess.run([gh, "auth", "token"], check=True, text=True, capture_output=True).stdout.strip()


def main():
    msg = sys.argv[1] if len(sys.argv) > 1 else "site: update"
    remote = git("remote", "get-url", "origin", cwd=ROOT).stdout.strip()
    if not os.path.isdir(os.path.join(DST, ".git")):
        os.makedirs(DST, exist_ok=True)
        subprocess.run(["git", "clone", "--branch", "gh-pages", "--single-branch", remote, DST], check=True)
    # mirror app/ into the checkout
    for name in os.listdir(DST):
        if name == ".git":
            continue
        p = os.path.join(DST, name)
        shutil.rmtree(p) if os.path.isdir(p) else os.remove(p)
    for name in os.listdir(SRC):
        if name in SKIP:
            continue
        s, d = os.path.join(SRC, name), os.path.join(DST, name)
        shutil.copytree(s, d) if os.path.isdir(s) else shutil.copy2(s, d)
    git("add", "-A")
    if git("diff", "--cached", "--quiet", check=False).returncode == 0:
        print("nothing to publish")
        return
    git("commit", "-m", msg)
    # the credential helper of this machine is not reliable for a second
    # checkout: push with a token from the GitHub CLI instead
    url = remote.replace("https://", "https://x-access-token:" + gh_token() + "@", 1)
    r = subprocess.run(["git", "-c", "credential.helper=", "push", url, "gh-pages"], cwd=DST,
                       text=True, capture_output=True)
    out = (r.stdout + r.stderr).replace(url, "https://github.com/…")
    print(out.strip())
    if r.returncode != 0:
        sys.exit(r.returncode)
    print("published to", remote, "(gh-pages)")


if __name__ == "__main__":
    main()
