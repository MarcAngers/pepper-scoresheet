# Local-preview server. The real app runs on Google Apps Script; this is not the
# production runtime.
#   /            -> the public wrapper page (templates/index.html). In production its
#                   iframe frames the DEPLOYED GAS app; for preview the src is
#                   rewritten to /dev so localhost shows this checkout, not whatever
#                   is live. /?live=1 frames the real deployment.
#   /dev         -> the actual scorekeeper UI (templates/host-index.html) with a mocked
#                   google.script.run backend, so the identity/search/sort flow can be
#                   exercised offline. Requires internet for the jQuery/Bootstrap CDNs.
#   /dev/stats   -> the stats dashboard (templates/host-stats.html), fed real numbers
#                   from the "db snapshot" CSVs via /dev-data/stats.json
import csv
import json
import re
from pathlib import Path

from flask import Flask, Response, render_template, request

app = Flask(__name__)

# The GameHistory sheet has no header row in the live spreadsheet (the header is only
# written for a freshly created sheet), so every row here is a game.
GAME_JSON_COLUMN = 4


def snapshot_dir():
	"""Newest 'db snapshot*' folder in the repo, or None."""
	candidates = sorted(Path(app.root_path).glob("db snapshot*"))
	return candidates[-1] if candidates else None


def snapshot_games():
	folder = snapshot_dir()
	if not folder:
		return [], []

	games = []
	history = next(folder.glob("*GameHistory.csv"), None)
	if history:
		# csv.field_size_limit default is plenty here; a game JSON is a few KB.
		with history.open(encoding="utf-8-sig", newline="") as fh:
			for row in csv.reader(fh):
				if len(row) <= GAME_JSON_COLUMN:
					continue
				raw = row[GAME_JSON_COLUMN]
				if not raw.startswith("{"):
					continue  # header row, if this snapshot has one
				try:
					games.append(json.loads(raw))
				except json.JSONDecodeError:
					continue

	roster = []
	players = next(folder.glob("*players.csv"), None)
	if players:
		with players.open(encoding="utf-8-sig", newline="") as fh:
			rows = list(csv.reader(fh))
		roster = [r[0].strip() for r in rows[1:] if r and r[0].strip()]

	return games, roster


def preview(template_name, script_name):
	"""Render a GAS host template for a plain browser load.

	The host templates list their script in <head> (it only runs there after the GAS
	recombine reorders things). For a straight browser load, move it to the bottom so
	jQuery/Bootstrap load first, and inject the mock backend just before it.
	"""
	html = Path(app.root_path, "templates", template_name).read_text(encoding="utf-8")
	html = html.replace("../static/", "/static/")

	# doGet adds this server-side via addMetaTag, so the templates do not carry it;
	# without it a plain browser load falls back to a 980px layout viewport and the
	# preview cannot show the real phone layout.
	html = html.replace(
		"<head>",
		'<head>\n    <meta name="viewport" content="width=device-width, initial-scale=1">',
		1,
	)
	html = html.replace('<script src="/static/%s"></script>' % script_name, "", 1)
	html = html.replace(
		'<script src="https://cdn.jsdelivr.net/npm/bootstrap@5.3.0/dist/js/bootstrap.bundle.min.js"></script>',
		'<script src="https://cdn.jsdelivr.net/npm/bootstrap@5.3.0/dist/js/bootstrap.bundle.min.js"></script>\n'
		'    <script src="/static/dev-mock.js"></script>\n'
		'    <script src="/static/%s"></script>' % script_name,
		1,
	)
	return html


@app.after_request
def no_cache(response):
	"""Preview assets are never cached.

	A browser-cached script.js/stats.js is indistinguishable from an edit that did
	not take effect, which is the one thing a preview server must not do.
	"""
	response.headers["Cache-Control"] = "no-store"
	return response


@app.route("/")
def index():
	"""The wrapper page, pointed at the local app instead of the live deployment."""
	html = Path(app.root_path, "templates", "index.html").read_text(encoding="utf-8")
	if request.args.get("live") != "1":
		html = re.sub(
			r'src="https://script\.google\.com/[^"]*"',
			'src="/dev"',
			html,
			count=1,
		)
	return html


@app.route("/dev")
def app_preview():
	# Mirrors the GAS doGet routing: the same URL with ?page=stats is the dashboard,
	# so the in-app link resolves here exactly as it does in production.
	if request.args.get("page") == "stats":
		return stats_preview()
	return preview("host-index.html", "script.js")


@app.route("/dev/stats")
def stats_preview():
	return preview("host-stats.html", "stats.js")


@app.route("/dev-data/stats.json")
def stats_data():
	"""Same payload shape as the backend getStatsData(), built from the snapshot."""
	games, roster = snapshot_games()
	return Response(
		json.dumps({"gameCount": len(games), "games": games, "roster": roster}),
		mimetype="application/json",
	)


if __name__ == "__main__":
	app.run(host="0.0.0.0")
