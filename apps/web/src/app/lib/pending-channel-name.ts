/** The New channel dialog hands its name to the editor once, outside the URL, so a reload or a shared link doesn't carry it. */
const pendingChannelNameKey = "payloadbay:new-channel-name";

export function handOverChannelName(name: string) {
	window.sessionStorage.setItem(pendingChannelNameKey, name);
}

export function takeChannelName() {
	const name = window.sessionStorage.getItem(pendingChannelNameKey) ?? "";
	window.sessionStorage.removeItem(pendingChannelNameKey);

	return name;
}
