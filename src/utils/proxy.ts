import type {
  GoogleNodeProbe,
  GoogleRegionPref,
  ProxiesPayload,
  ProxyGroup,
  ProxyNode,
  PurityReport,
} from "../types";

const PREFERRED_GROUP_RE = /节点选择|proxy|代理|选择/i;
const META_GROUP_TYPES = new Set([
  "selector",
  "urltest",
  "fallback",
  "loadbalance",
  "relay",
  "compatible",
  "direct",
  "reject",
]);
const INFO_NODE_RE =
  /(剩余流量|套餐到期|距离下次重置|下次重置|到期|官网|防失联|客服|群组|公告|网址|邀请|traffic|expire|reset|website)/i;
const RESIDENTIAL_HINT_RE =
  /(家宽|住宅|原生|静态|独享|双\s*isp|\bisp\b|residential|native|static)/i;

const REGION_RULES: {
  code: string;
  label: string;
  restricted: boolean;
  pattern: RegExp;
}[] = [
  // 受限地区优先判断（防止如 Russia 中的 "us" 被误判为美国）
  {
    code: "HK",
    label: "香港",
    restricted: true,
    pattern: /香港|hong\s*kong|🇭🇰|\bhk\b|^hk(?=[A-Z0-9_\-\s])/i,
  },
  {
    code: "MO",
    label: "澳门",
    restricted: true,
    pattern: /澳门|澳門|macao|macau|🇲🇴|\bmo\b|^mo(?=[A-Z0-9_\-\s])/i,
  },
  {
    code: "CN",
    label: "中国大陆",
    restricted: true,
    pattern: /中国|回国|大陆|内地|🇨🇳|\bcn\b|^cn(?=[A-Z0-9_\-\s])/i,
  },
  {
    code: "RU",
    label: "俄罗斯",
    restricted: true,
    pattern: /俄罗斯|俄羅斯|莫斯科|russia|moscow|🇷🇺|\bru\b|^ru(?=[A-Z0-9_\-\s])/i,
  },
  {
    code: "BY",
    label: "白俄罗斯",
    restricted: true,
    pattern: /白俄|belarus|🇧🇾|\bby\b/i,
  },
  {
    code: "IR",
    label: "伊朗",
    restricted: true,
    pattern: /伊朗|iran|🇮🇷|\bir\b/i,
  },
  {
    code: "KP",
    label: "朝鲜",
    restricted: true,
    pattern: /朝鲜|north\s*korea|🇰🇵|\bkp\b/i,
  },
  // Gemini 支持地区
  {
    code: "US",
    label: "美国",
    restricted: false,
    pattern:
      /美国|美國|美西|美东|洛杉矶|洛杉磯|圣何塞|聖何塞|西雅图|西雅圖|硅谷|纽约|紐約|芝加哥|达拉斯|凤凰城|鳳凰城|波特兰|united\s*states|america|usa|los\s*angeles|san\s*jose|seattle|silicon\s*valley|new\s*york|dallas|chicago|🇺🇸|\bus\b|^us(?=[A-Z0-9_\-\s])/i,
  },
  {
    code: "JP",
    label: "日本",
    restricted: false,
    pattern: /日本|东京|東京|大阪|埼玉|名古屋|japan|tokyo|osaka|🇯🇵|\bjp\b|^jp(?=[A-Z0-9_\-\s])/i,
  },
  {
    code: "SG",
    label: "新加坡",
    restricted: false,
    pattern: /新加坡|狮城|獅城|singapore|🇸🇬|\bsg\b|^sg(?=[A-Z0-9_\-\s])/i,
  },
  {
    code: "TW",
    label: "台湾",
    restricted: false,
    pattern: /台湾|台灣|台北|臺北|新北|高雄|taiwan|taipei|🇹🇼|\btw\b|^tw(?=[A-Z0-9_\-\s])/i,
  },
  {
    code: "KR",
    label: "韩国",
    restricted: false,
    pattern: /韩国|韓國|首尔|首爾|春川|korea|seoul|🇰🇷|\bkr\b|^kr(?=[A-Z0-9_\-\s])/i,
  },
  {
    code: "UK",
    label: "英国",
    restricted: false,
    pattern:
      /英国|英國|伦敦|倫敦|曼彻斯特|united\s*kingdom|britain|england|london|🇬🇧|\b(?:uk|gb)\b|^(?:uk|gb)(?=[A-Z0-9_\-\s])/i,
  },
  {
    code: "DE",
    label: "德国",
    restricted: false,
    pattern: /德国|德國|法兰克福|法蘭克福|柏林|germany|frankfurt|berlin|🇩🇪|\bde\b|^de(?=[A-Z0-9_\-\s])/i,
  },
  {
    code: "CA",
    label: "加拿大",
    restricted: false,
    pattern: /加拿大|多伦多|多倫多|温哥华|溫哥華|蒙特利尔|canada|toronto|vancouver|🇨🇦|\bca\b|^ca(?=[A-Z0-9_\-\s])/i,
  },
  {
    code: "AU",
    label: "澳大利亚",
    restricted: false,
    pattern: /澳大利亚|澳大利亞|澳洲|悉尼|墨尔本|australia|sydney|melbourne|🇦🇺|\bau\b|^au(?=[A-Z0-9_\-\s])/i,
  },
  {
    code: "NL",
    label: "荷兰",
    restricted: false,
    pattern: /荷兰|荷蘭|阿姆斯特丹|netherlands|holland|amsterdam|🇳🇱|\bnl\b|^nl(?=[A-Z0-9_\-\s])/i,
  },
  {
    code: "MY",
    label: "马来西亚",
    restricted: false,
    pattern: /马来西亚|馬來西亞|吉隆坡|malaysia|kuala\s*lumpur|🇲🇾|\bmy\b|^my(?=[A-Z0-9_\-\s])/i,
  },
];

export interface NodeRegionInfo {
  code: string;
  label: string;
  restricted: boolean;
  residentialHint: boolean;
}

export interface GoogleNodeRecommendation {
  nodeName: string;
  nodeType: string;
  region: NodeRegionInfo;
  score: number;
  crossRegion: boolean;
  unavailable: boolean;
  bothOk: boolean;
  apiOk: boolean;
  allOk: boolean;
  stable: boolean;
  isUdp: boolean;
  jitterMs: number | null;
  delayMs: number | null;
  probe: GoogleNodeProbe | null;
  historyScore: number | null;
}

export function isUdpProtocolNode(nodeName: string, nodeType?: string): boolean {
  const t = (nodeType ?? "").trim().toLowerCase();
  if (t.includes("hysteria") || t.includes("tuic") || t.includes("wireguard") || t.includes("quic")) {
    return true;
  }
  return /(?:^|[\s\-_|🚀])hy[12]?(?:[\s\-_\d]|$)|hysteria|tuic/i.test(nodeName);
}

export function isInfoOrMetaNode(name: string, nodeType?: string): boolean {
  const upper = name.trim().toUpperCase();
  if (!upper || upper === "DIRECT" || upper === "REJECT" || upper === "GLOBAL") {
    return true;
  }
  if (nodeType && META_GROUP_TYPES.has(nodeType.trim().toLowerCase())) {
    return true;
  }
  return INFO_NODE_RE.test(name);
}

export function detectNodeRegion(name: string): NodeRegionInfo {
  const residentialHint = RESIDENTIAL_HINT_RE.test(name);
  for (const rule of REGION_RULES) {
    if (rule.pattern.test(name)) {
      return {
        code: rule.code,
        label: rule.label,
        restricted: rule.restricted,
        residentialHint,
      };
    }
  }
  return {
    code: "OTHER",
    label: "其他地区",
    restricted: false,
    residentialHint,
  };
}

export function getGoogleCandidateNodes(
  proxies: ProxiesPayload | null,
  group: ProxyGroup | null,
  regionPref: GoogleRegionPref
): string[] {
  if (!group) return [];
  const seen = new Set<string>();
  const usNodes: string[] = [];
  const otherNodes: string[] = [];

  for (const name of group.all) {
    if (seen.has(name)) continue;
    seen.add(name);
    const node = proxies?.nodes[name];
    if (isInfoOrMetaNode(name, node?.nodeType)) continue;
    const region = detectNodeRegion(name);
    if (region.restricted) continue;
    if (region.code === "US") {
      usNodes.push(name);
    } else {
      otherNodes.push(name);
    }
  }

  if (regionPref === "us") {
    return usNodes.slice(0, 40);
  }
  return [...usNodes, ...otherNodes].slice(0, 40);
}

function getEffectiveDelay(
  probe: GoogleNodeProbe | null,
  node: ProxyNode | undefined
): number | null {
  if (probe) {
    return probe.apiDelayMs ?? probe.googleDelayMs ?? probe.geminiDelayMs ?? node?.delay ?? null;
  }
  return node?.delay ?? null;
}

export function rankGoogleFriendlyNodes(params: {
  proxies: ProxiesPayload | null;
  group: ProxyGroup | null;
  regionPref: GoogleRegionPref;
  probeMap: Record<string, GoogleNodeProbe>;
  purityReports: PurityReport[];
}): GoogleNodeRecommendation[] {
  const { proxies, group, regionPref, probeMap, purityReports } = params;
  if (!group) return [];

  const historyScoreMap = new Map<string, number>();
  for (const report of purityReports) {
    if (!report.nodeName || report.googleGemini?.score === undefined) continue;
    const raw = report.nodeName.trim();
    if (!historyScoreMap.has(raw)) {
      historyScoreMap.set(raw, report.googleGemini.score);
    }
    const parts = raw.split(" / ");
    const leaf = parts[parts.length - 1].trim();
    if (leaf && !historyScoreMap.has(leaf)) {
      historyScoreMap.set(leaf, report.googleGemini.score);
    }
  }

  const seen = new Set<string>();
  const items: GoogleNodeRecommendation[] = [];

  for (const nodeName of group.all) {
    if (seen.has(nodeName)) continue;
    seen.add(nodeName);
    const node = proxies?.nodes[nodeName];
    if (isInfoOrMetaNode(nodeName, node?.nodeType)) continue;

    const region = detectNodeRegion(nodeName);
    if (region.restricted) continue;
    if (regionPref === "us" && region.code !== "US") continue;

    let regionScore = 0;
    const crossRegion = false;
    if (regionPref === "us") {
      regionScore = 18;
    } else {
      switch (region.code) {
        case "US":
          regionScore = 18;
          break;
        case "JP":
        case "SG":
        case "TW":
          regionScore = 16;
          break;
        case "KR":
        case "CA":
        case "AU":
          regionScore = 15;
          break;
        case "UK":
        case "DE":
        case "NL":
          regionScore = 14;
          break;
        case "MY":
          regionScore = 12;
          break;
        default:
          regionScore = 10;
          break;
      }
    }

    const probe = probeMap[nodeName] ?? null;
    const delayMs = getEffectiveDelay(probe, node);
    const isUdp = isUdpProtocolNode(nodeName, node?.nodeType);
    let probeOrDelayScore = 0;
    let unavailable = false;
    let bothOk = false;
    let apiOk = false;
    let allOk = false;
    let stable = false;
    let jitterMs: number | null = null;

    if (probe) {
      apiOk = Boolean(probe.apiOk);
      bothOk = Boolean(probe.googleOk && probe.geminiOk);
      allOk = Boolean(probe.googleOk && probe.geminiOk && probe.apiOk);
      stable = Boolean(probe.stable);
      jitterMs = probe.jitterMs ?? null;

      if (allOk) {
        probeOrDelayScore = 44;
      } else if (probe.googleOk && apiOk) {
        probeOrDelayScore = 28;
      } else if (bothOk) {
        probeOrDelayScore = 14;
      } else if (probe.googleOk) {
        probeOrDelayScore = 8;
      } else {
        probeOrDelayScore = -60;
        unavailable = true;
      }

      if (probe.googleOk) {
        const stabilityBonus = stable ? 8 : jitterMs !== null ? 0 : -8;
        probeOrDelayScore += stabilityBonus;
        const d = probe.apiDelayMs ?? probe.googleDelayMs ?? 999;
        const latencyBonus =
          d < 200 ? 10 : d < 320 ? 7 : d < 500 ? 4 : d < 800 ? 1 : 0;
        probeOrDelayScore += latencyBonus;
      }
    } else {
      const d = node?.delay ?? null;
      if (d === null) {
        probeOrDelayScore = 8;
      } else if (d <= 0) {
        probeOrDelayScore = -30;
      } else if (d < 200) {
        probeOrDelayScore = 20;
      } else if (d < 350) {
        probeOrDelayScore = 15;
      } else if (d < 600) {
        probeOrDelayScore = 10;
      } else {
        probeOrDelayScore = 5;
      }
    }

    const protocolBonus = isUdp ? -10 : 4;
    const residentialBonus = region.residentialHint ? 6 : 0;
    const historyScore = historyScoreMap.get(nodeName) ?? null;
    let purityBonus = 0;
    if (historyScore !== null) {
      if (historyScore >= 85) purityBonus = 14;
      else if (historyScore >= 70) purityBonus = 6;
      else if (historyScore < 40) purityBonus = -30;
      else if (historyScore < 55) purityBonus = -18;
    }

    const rawScore =
      regionScore + probeOrDelayScore + protocolBonus + residentialBonus + purityBonus;
    const score = Math.max(0, Math.min(100, Math.round(rawScore)));

    items.push({
      nodeName,
      nodeType: node?.nodeType ?? "PROXY",
      region,
      score,
      crossRegion,
      unavailable,
      bothOk,
      apiOk,
      allOk,
      stable,
      isUdp,
      jitterMs,
      delayMs,
      probe,
      historyScore,
    });
  }

  items.sort((a, b) => {
    if (a.unavailable !== b.unavailable) {
      return a.unavailable ? 1 : -1;
    }
    if (a.allOk !== b.allOk) {
      return a.allOk ? -1 : 1;
    }
    if (a.apiOk !== b.apiOk) {
      return a.apiOk ? -1 : 1;
    }
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    const da = a.delayMs !== null && a.delayMs > 0 ? a.delayMs : Number.POSITIVE_INFINITY;
    const db = b.delayMs !== null && b.delayMs > 0 ? b.delayMs : Number.POSITIVE_INFINITY;
    return da - db;
  });

  return items;
}

export function groupTypeLabel(groupType: string): string {
  switch (groupType) {
    case "Selector":
      return "手动";
    case "URLTest":
      return "自动测速";
    case "Fallback":
      return "故障转移";
    case "LoadBalance":
      return "负载均衡";
    case "Relay":
      return "链式代理";
    default:
      return groupType;
  }
}

export function pickDefaultGroup(groups: ProxyGroup[]): ProxyGroup | null {
  if (groups.length === 0) return null;
  return (
    groups.find(
      (g) => g.groupType === "Selector" && PREFERRED_GROUP_RE.test(g.name)
    ) ??
    groups.find((g) => g.groupType === "Selector") ??
    groups[0]
  );
}

export function resolveProxyChain(
  proxies: ProxiesPayload | null,
  groupName: string
): { chain: string[]; leafName: string; leafNode: ProxyNode | null } {
  if (!proxies || !groupName) {
    return { chain: [], leafName: "", leafNode: null };
  }
  const groupMap = new Map(proxies.groups.map((g) => [g.name, g]));
  const startGroup = groupMap.get(groupName);
  if (!startGroup) {
    return {
      chain: [groupName],
      leafName: groupName,
      leafNode: proxies.nodes[groupName] ?? null,
    };
  }

  const chain: string[] = [startGroup.name];
  const visited = new Set<string>([startGroup.name]);
  let cur = startGroup.now;

  for (let i = 0; i < 8 && cur; i++) {
    chain.push(cur);
    if (visited.has(cur)) break;
    visited.add(cur);
    const nextGroup = groupMap.get(cur);
    if (!nextGroup || !nextGroup.now) break;
    cur = nextGroup.now;
  }

  const leafName = cur || startGroup.name;
  return {
    chain,
    leafName,
    leafNode: proxies.nodes[leafName] ?? null,
  };
}
