
(() => {
  const API = "https://api.esportex.site/api/streams";

  async function loadFootballMatches() {
    const fixtures = document.getElementById("football-fixtures");
    if (!fixtures) return;

    fixtures.innerHTML = '<div class="empty">Loading football streams...</div>';

    try {
      const response = await fetch(API);
      if (!response.ok) throw new Error("Unable to reach stream service.");

      const data = await response.json();
      const matches = data.football || [];

      if (!matches.length) {
        fixtures.textContent = "No football streams available.";
        return;
      }

      fixtures.innerHTML = "";

      matches.forEach((match) => {
        const card = document.createElement("article");
        card.className = "football-match-card";

        const title = document.createElement("h3");
        title.textContent = match.tag || "Football match";
        card.appendChild(title);

        const league = document.createElement("p");
        league.textContent = match.league || "";
        card.appendChild(league);

        const kickoff = document.createElement("p");
        kickoff.textContent = match.kickoff
          ? new Date(match.kickoff.replace(" ", "T") + "+07:00").toLocaleString()
          : "Kickoff time unavailable";
        card.appendChild(kickoff);

        const servers = match.iframes || [];

        if (!servers.length) {
          const note = document.createElement("p");
          note.textContent = "No stream currently available.";
          card.appendChild(note);
        }

        servers.forEach((server) => {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "btn";
          button.textContent = "WATCH · " + (server.server || "Server");

          button.addEventListener("click", () => {
            const detail = document.getElementById("football-match-detail");
            const playerArea = document.getElementById("embed-sportex-player-wrap");
            const player = document.getElementById("embed-sportex-player");

            if (!detail || !playerArea || !player) {
              alert("The football player area has not been added yet.");
              return;
            }

            document.getElementById("football-fixtures").hidden = true;
            detail.hidden = false;
            player.src = server.url;
            playerArea.hidden = false;
          });

          card.appendChild(button);
        });

        fixtures.appendChild(card);
      });

    } catch (error) {
      fixtures.textContent = "Unable to load football streams: " + error.message;
    }
  }

  window.loadFootballMatches = loadFootballMatches;

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", loadFootballMatches);
  } else {
    loadFootballMatches();
  }
})();
