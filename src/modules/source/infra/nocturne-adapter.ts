import { createSyosetuFamilyAdapter } from "./syosetu-family";

// Nocturne uses Syosetu's response formats. Its HTML pages require over18=yes.
export const nocturneAdapter = createSyosetuFamilyAdapter({
  site: "nocturne",
  isAdult: true,
  novelHost: "https://novel18.syosetu.com",
  apiBase: "https://api.syosetu.com/novel18api/api/",
  cookieHeader: "over18=yes",
  urlHost: "novel18.syosetu.com",
});
