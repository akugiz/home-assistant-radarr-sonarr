# Radarr & Sonarr Activity for Home Assistant

A standalone dashboard card for movie and TV download queues, import warnings and recent history. It uses Home Assistant’s built-in Radarr and Sonarr connections. You can use either service or both.

## Install

1. In Home Assistant, open **Settings → Devices & services → Add integration**. Set up **Radarr** and/or **Sonarr** with the corresponding server URL and API key.
2. In **HACS → Custom repositories**, add `https://github.com/akugiz/home-assistant-radarr-sonarr` under **Integration**. Download **Radarr & Sonarr Activity** and restart Home Assistant.
3. In **Settings → Devices & services → Add integration**, select **Radarr & Sonarr Activity**. Select the household members who can view activity. Administrators already have access. Change the list later under **Reconfigure**.
4. Open **Edit dashboard → Add card → Radarr & Sonarr Activity**. The editor has switches for movies, TV, queue and history.

Radarr movies and Sonarr series appear in separate columns, stacked on narrow cards. Each title starts collapsed with its cover and a labelled status line. Select the title to expand or collapse its events. Expanded titles stay open across normal refreshes. TV event lines include the episode number when available. Colours reflect the queue, file and availability information returned for the displayed activity. Posters use public HTTPS artwork when available.

Set **Maximum movies** and **Maximum TV shows** in the card editor to limit the number of titles in each column across all its servers. Zero shows all matching titles returned for the selected tab. Activity still uses the latest queue and history pages. The YAML keys are `max_movies` and `max_shows`.

The status buttons below the heading switch between activity and the connected libraries. Downloaded and missing titles have separate monitored and unmonitored filters. Queued titles take precedence. Unreleased uses Radarr availability and future Sonarr air dates. Matching TV episodes are grouped by show. Library snapshots are fetched on demand and reused for two minutes.

The card fetches activity when opened and every 30 seconds. Each server shows up to 15 queue items and its 15 latest history events. Queue details include available progress, ETA and import messages. History shows grabs, imports and failures, with timestamps.

Expand a Radarr movie in Activity, or find it in a status tab, and select **Interactive search**. Select one or more indexers below the release count, or choose **All indexers** to reset. Combine this with the text filter. Click **Size**, **Age**, or **Seeders / leeches** to sort highest first and click again to reverse. Age sorts by hours and peers sort by seeder count. Searches run on demand with the configured Radarr instance. Home Assistant administrators can click **Download** to send the selected release to Radarr’s configured download client. Flagged releases show a confirmation. Allowed viewers retain read-only access.

For a Sonarr series, select **Interactive search**, choose the episode and press **Search releases**. The same indexer filters, numeric sorts and administrator Download button apply. Season packs are labelled and can contain additional episodes.

## Manual dashboard YAML

```yaml
type: custom:radarr-sonarr-activity-card
title: Media activity
radarr: true
sonarr: true
queue: true
history: true
```

The integration registers the JavaScript module automatically for dashboards with storage-managed resources. For YAML-managed resources, add `/radarr_sonarr_activity/activity-card.js?v=1.8.0` as a module. If you tried the activity card from the Seerr development branch, change its dashboard type to the one above and select viewers in this integration.
