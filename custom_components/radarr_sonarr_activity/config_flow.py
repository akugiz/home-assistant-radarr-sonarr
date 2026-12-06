"""Choose household members who may view activity."""

import voluptuous as vol
from homeassistant import config_entries
from homeassistant.helpers import selector

from .const import DOMAIN, VIEWERS


class ActivityFlow(config_entries.ConfigFlow, domain=DOMAIN):
    VERSION = 1

    async def async_step_user(self, user_input=None):
        await self.async_set_unique_id(DOMAIN)
        self._abort_if_unique_id_configured()
        return await self._viewers_form("user", user_input)

    async def async_step_reconfigure(self, user_input=None):
        return await self._viewers_form("reconfigure", user_input, self._get_reconfigure_entry())

    async def _viewers_form(self, step, user_input, entry=None):
        choices = [
            {"value": user.id, "label": user.name or user.id}
            for user in await self.hass.auth.async_get_users()
            if user.is_active and not user.system_generated and not user.is_admin
        ]
        choices.sort(key=lambda item: item["label"].casefold())
        eligible = {item["value"] for item in choices}
        if user_input is not None:
            data = {VIEWERS: [uid for uid in user_input.get(VIEWERS, []) if uid in eligible]}
            if entry is not None:
                return self.async_update_reload_and_abort(entry, data=data)
            return self.async_create_entry(title="Radarr & Sonarr Activity", data=data)
        saved = [uid for uid in entry.data.get(VIEWERS, []) if uid in eligible] if entry else []
        schema = vol.Schema({
            vol.Optional(VIEWERS, default=saved): selector.SelectSelector(selector.SelectSelectorConfig(
                options=choices, multiple=True, mode=selector.SelectSelectorMode.DROPDOWN
            ))
        })
        return self.async_show_form(step_id=step, data_schema=schema)
