import dhaaraPortrait from '../assets/images/profile_card_dhaara_1796589556181.jpg';
import mehekPortrait from '../assets/images/profile_card_mehek_1796589555377.jpg';
import nusratPortrait from '../assets/images/profile_card_nusrat_1796589555716.jpg';
import sonaliPortrait from '../assets/images/profile_card_sonali_1796589556379.jpg';
import taniaPortrait from '../assets/images/profile_card_tania_1796589556401.jpg';

export type DiscoverFeedTab = 'nearby' | 'discover' | 'friends';

export interface DiscoverPersona {
  id: string;
  name: string;
  avatarUrl: string;
  region: string;
  language: string;
  level: number;
  caption: string;
  tabs: DiscoverFeedTab[];
}

export const DISCOVER_PERSONAS: DiscoverPersona[] = [
  {
    id: 'israt',
    name: 'Israt Jahan',
    avatarUrl: './my-logo.jpg',
    region: 'BGD',
    language: 'বাংলা',
    level: 7,
    caption: 'Online for video call',
    tabs: ['discover', 'nearby', 'friends'],
  },
  {
    id: 'nusrat',
    name: 'Magic queen',
    avatarUrl: nusratPortrait,
    region: 'BGD',
    language: 'English',
    level: 6,
    caption: 'hello dear call me',
    tabs: ['discover', 'nearby'],
  },
  {
    id: 'dhaara',
    name: 'Dhaara',
    avatarUrl: dhaaraPortrait,
    region: 'IND',
    language: 'Telugu',
    level: 6,
    caption: 'Let’s talk live',
    tabs: ['discover', 'friends'],
  },
  {
    id: 'pakhi',
    name: 'রাতজাগা-পাখি',
    avatarUrl: mehekPortrait,
    region: 'BGD',
    language: 'বাংলা',
    level: 5,
    caption: 'call me',
    tabs: ['discover', 'nearby', 'friends'],
  },
  {
    id: 'sonali',
    name: 'Sonali roy',
    avatarUrl: sonaliPortrait,
    region: 'IND',
    language: 'Hindi',
    level: 6,
    caption: 'Available now',
    tabs: ['discover', 'nearby'],
  },
  {
    id: 'tania',
    name: 'Wlc everyone',
    avatarUrl: taniaPortrait,
    region: 'BGD',
    language: 'English',
    level: 7,
    caption: 'Say hi in inbox',
    tabs: ['discover', 'friends'],
  },
];
