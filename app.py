# Local-preview server. The real app runs on Google Apps Script; this is not the
# production runtime.
#   /      -> the public wrapper page (templates/index.html)
#   /app   -> the actual scorekeeper UI (templates/host-index.html) with a mocked
#             google.script.run backend, so the identity/search/sort flow can be
#             exercised offline. Requires internet for the jQuery/Bootstrap CDNs.
from pathlib import Path
from flask import Flask, render_template

app = Flask(__name__)


@app.route("/")
def index():
	return render_template("index.html")


@app.route("/dev")
def app_preview():
	html = Path(app.root_path, "templates", "host-index.html").read_text(encoding="utf-8")

	# Resolve the local-preview asset paths to Flask's /static route.
	html = html.replace("../static/", "/static/")

	# host-index.html lists script.js in the <head> (it only runs there after the GAS
	# recombine reorders things). For a straight browser load, move it to the bottom so
	# jQuery/Bootstrap load first, and inject the mock backend just before it.
	html = html.replace('<script src="/static/script.js"></script>', "", 1)
	html = html.replace(
		'<script src="https://cdn.jsdelivr.net/npm/bootstrap@5.3.0/dist/js/bootstrap.bundle.min.js"></script>',
		'<script src="https://cdn.jsdelivr.net/npm/bootstrap@5.3.0/dist/js/bootstrap.bundle.min.js"></script>\n'
		'    <script src="/static/dev-mock.js"></script>\n'
		'    <script src="/static/script.js"></script>',
		1,
	)
	return html


if __name__ == "__main__":
	app.run(host="0.0.0.0")