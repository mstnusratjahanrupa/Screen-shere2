import dhaaraPortrait from '../assets/images/profile_card_dhaara_1796589556181.jpg';
import mehekPortrait from '../assets/images/profile_card_mehek_1796589555377.jpg';
import nusratPortrait from '../assets/images/profile_card_nusrat_1796589555716.jpg';
import sonaliPortrait from '../assets/images/profile_card_sonali_1796589556379.jpg';
import taniaPortrait from '../assets/images/profile_card_tania_1796589556401.jpg';
import profileAvatar from '../assets/images/profile_avatar_1796412221580.jpg';

export type DiscoverFeedTab = 'nearby' | 'discover' | 'friends';

export interface DiscoverPersona {
  id: string;
  profileNumber: number;
  name: string;
  avatarUrl: string;
  videoUrl?: string;
  region: string;
  language: string;
  level: number;
  caption: string;
  tabs: DiscoverFeedTab[];
}

export interface ProfileOverride {
  profileId: string;
  scope: 'chatmeet';
  name: string;
  caption: string;
  avatarUrl: string;
  avatarTelegramFileId: string;
  videoUrl: string;
  videoTelegramFileId: string;
  videoFileName: string;
  updatedAtMs: number;
}

export const TOTAL_DISCOVER_PROFILES = 1000;

const FIRST_NAMES = [
  'Nusrat', 'Mim', 'Sadia', 'Sumaiya', 'Tania', 'Jannat', 'Fariha', 'Lamia', 'Meher', 'Samira',
  'Riya', 'Ananya', 'Priya', 'Pooja', 'Neha', 'Kavya', 'Sneha', 'Shreya', 'Diya', 'Aditi',
  'Mahi', 'Farhana', 'Tasnim', 'Safa', 'Maliha', 'Raisa', 'Nafisa', 'Humayra', 'Zoya', 'Alisha',
  'Ayesha', 'Fatima', 'Hira', 'Kiran', 'Sana', 'Mahira', 'Iqra', 'Nadia', 'Sonia', 'Maya',
  'Aarohi', 'Nandini', 'Ishita', 'Ritika', 'Tanvi', 'Roshni', 'Kajal', 'Simran', 'Muskan', 'Pari',
  'Sabina', 'Salma', 'Lubna', 'Tahmina', 'Sharmin', 'Brishty', 'Keya', 'Shila', 'Nila', 'Oishi',
];

const LAST_NAMES = [
  'Jahan', 'Islam', 'Akter', 'Khatun', 'Rahman', 'Chowdhury', 'Ahmed', 'Hasan', 'Roy', 'Sen',
  'Das', 'Sarkar', 'Khan', 'Patel', 'Sharma', 'Verma', 'Nair', 'Reddy', 'Kapoor', 'Malhotra',
  'Ali', 'Begum', 'Sultana', 'Hossain', 'Siddiqui', 'Mirza', 'Qureshi', 'Raza', 'Bhat', 'Joshi',
  'Queen', 'Angel', 'Star', 'Rose', 'Moon', 'Spark', 'Breeze', 'Live', 'Smile', 'Heart',
];

const CAPTIONS = [
  'Online for video call',
  'Hello dear, call me',
  'Let’s talk live right now',
  'Available for video chat',
  'Say hi in inbox',
  'Waiting for your call',
  'Free for private video chat',
  'Message me anytime',
  'Online & ready to talk',
  'Tap to start live video',
  'Looking for new friends',
  'Late night live chat',
];

const REGIONS: Array<{ region: string; language: string }> = [
  { region: 'BGD', language: 'বাংলা' },
  { region: 'BGD', language: 'English' },
  { region: 'IND', language: 'Hindi' },
  { region: 'IND', language: 'বাংলা' },
  { region: 'IND', language: 'Telugu' },
  { region: 'PAK', language: 'Urdu' },
  { region: 'UAE', language: 'English' },
  { region: 'NPL', language: 'Nepali' },
  { region: 'SGP', language: 'English' },
  { region: 'GBR', language: 'English' },
];

const PORTRAIT_POOL = [
  profileAvatar,
  nusratPortrait,
  dhaaraPortrait,
  mehekPortrait,
  sonaliPortrait,
  taniaPortrait,
];

const SEED_PROFILES: Array<Omit<DiscoverPersona, 'id' | 'profileNumber'>> = [
  {
    name: 'Israt Jahan',
    avatarUrl: './my-logo.jpg',
    region: 'BGD',
    language: 'বাংলা',
    level: 7,
    caption: 'Online for video call',
    tabs: ['discover', 'nearby', 'friends'],
  },
  {
    name: 'Magic queen',
    avatarUrl: nusratPortrait,
    region: 'BGD',
    language: 'English',
    level: 6,
    caption: 'hello dear call me',
    tabs: ['discover', 'nearby'],
  },
  {
    name: 'Dhaara',
    avatarUrl: dhaaraPortrait,
    region: 'IND',
    language: 'Telugu',
    level: 6,
    caption: 'Let’s talk live',
    tabs: ['discover', 'friends'],
  },
  {
    name: 'রাতজাগা-পাখি',
    avatarUrl: mehekPortrait,
    region: 'BGD',
    language: 'বাংলা',
    level: 5,
    caption: 'call me',
    tabs: ['discover', 'nearby', 'friends'],
  },
  {
    name: 'Sonali roy',
    avatarUrl: sonaliPortrait,
    region: 'IND',
    language: 'Hindi',
    level: 6,
    caption: 'Available now',
    tabs: ['discover', 'nearby'],
  },
  {
    name: 'Wlc everyone',
    avatarUrl: taniaPortrait,
    region: 'BGD',
    language: 'English',
    level: 7,
    caption: 'Say hi in inbox',
    tabs: ['discover', 'friends'],
  },
];

export function formatProfileId(indexOneBased: number): string {
  return `profile_${String(indexOneBased).padStart(4, '0')}`;
}

function buildDiscoverPersonas(): DiscoverPersona[] {
  const list: DiscoverPersona[] = [];
  for (let i = 1; i <= TOTAL_DISCOVER_PROFILES; i++) {
    const id = formatProfileId(i);
    if (i <= SEED_PROFILES.length) {
      list.push({
        id,
        profileNumber: i,
        ...SEED_PROFILES[i - 1],
      });
      continue;
    }

    const idx = i - 1;
    const first = FIRST_NAMES[(idx * 7 + Math.floor(idx / 11)) % FIRST_NAMES.length];
    const last = LAST_NAMES[(idx * 13 + Math.floor(idx / 7)) % LAST_NAMES.length];
    const reg = REGIONS[(idx * 3 + Math.floor(idx / 5)) % REGIONS.length];
    const caption = CAPTIONS[(idx * 5) % CAPTIONS.length];
    const avatarUrl = PORTRAIT_POOL[idx % PORTRAIT_POOL.length];
    const level = 3 + ((idx * 11) % 16);

    const tabs: DiscoverFeedTab[] = ['discover'];
    if (idx % 2 === 0 || idx % 5 === 0) tabs.push('nearby');
    if (idx % 3 === 0 || idx % 4 === 0) tabs.push('friends');

    list.push({
      id,
      profileNumber: i,
      name: `${first} ${last}`,
      avatarUrl,
      region: reg.region,
      language: reg.language,
      level,
      caption,
      tabs,
    });
  }
  return list;
}

export const DISCOVER_PERSONAS: DiscoverPersona[] = buildDiscoverPersonas();

export function applyProfileOverrides(
  baseList: DiscoverPersona[],
  overrides: Record<string, ProfileOverride>,
): DiscoverPersona[] {
  if (!overrides || Object.keys(overrides).length === 0) {
    return baseList;
  }
  return baseList.map((persona) => {
    const ov = overrides[persona.id];
    if (!ov) return persona;
    return {
      ...persona,
      name: ov.name || persona.name,
      caption: ov.caption || persona.caption,
      avatarUrl: ov.avatarUrl || persona.avatarUrl,
      videoUrl: ov.videoUrl || persona.videoUrl,
    };
  });
}
