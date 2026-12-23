// "Sounds that matter": each alert groups the YAMNet (AudioSet) classes that mean the same
// thing to a listener. The detector combines the scores of a group's labels into one.
export const ALERTS = [
  {
    id: 'siren',
    name: 'Emergency siren',
    icon: '🚨',
    urgent: true,
    threshold: 0.3,
    labels: ['Siren', 'Civil defense siren', 'Police car (siren)', 'Ambulance (siren)', 'Fire engine, fire truck (siren)', 'Emergency vehicle'],
  },
  {
    id: 'smoke',
    name: 'Alarm (smoke, fire, car)',
    icon: '🔥',
    urgent: true,
    threshold: 0.3,
    // The generic "Alarm" class is left out on purpose: YAMNet also raises it for sirens and
    // ringing phones, which have their own alerts.
    labels: ['Smoke detector, smoke alarm', 'Fire alarm', 'Beep, bleep', 'Buzzer', 'Car alarm'],
  },
  {
    id: 'horn',
    name: 'Vehicle horn',
    icon: '🚗',
    urgent: true,
    threshold: 0.3,
    labels: ['Vehicle horn, car horn, honking', 'Toot', 'Air horn, truck horn', 'Train horn', 'Bicycle bell'],
  },
  {
    id: 'doorbell',
    name: 'Doorbell',
    icon: '🔔',
    urgent: false,
    threshold: 0.3,
    labels: ['Doorbell', 'Ding-dong', 'Ding', 'Chime', 'Bell'],
  },
  {
    id: 'knock',
    name: 'Knock on the door',
    icon: '🚪',
    urgent: false,
    threshold: 0.35,
    labels: ['Knock'],
  },
  {
    id: 'phone',
    name: 'Phone ringing',
    icon: '📞',
    urgent: false,
    threshold: 0.3,
    labels: ['Telephone bell ringing', 'Ringtone', 'Telephone', 'Alarm clock'],
  },
  {
    id: 'baby',
    name: 'Baby crying',
    icon: '👶',
    urgent: false,
    threshold: 0.35,
    labels: ['Baby cry, infant cry', 'Crying, sobbing', 'Whimper'],
  },
  {
    id: 'shout',
    name: 'Shouting or screaming',
    icon: '📣',
    urgent: true,
    threshold: 0.4,
    labels: ['Shout', 'Yell', 'Screaming', 'Children shouting', 'Bellow'],
  },
  {
    id: 'dog',
    name: 'Dog barking',
    icon: '🐕',
    urgent: false,
    threshold: 0.4,
    labels: ['Bark', 'Dog', 'Bow-wow', 'Howl'],
  },
  {
    id: 'glass',
    name: 'Glass breaking',
    icon: '💥',
    urgent: true,
    threshold: 0.35,
    labels: ['Shatter', 'Glass', 'Breaking', 'Smash, crash'],
  },
];

export const DEFAULT_ENABLED = ['siren', 'smoke', 'horn', 'doorbell', 'knock', 'phone', 'baby', 'shout', 'glass'];

const LABEL_TO_ALERT = new Map();
for (const alert of ALERTS) for (const label of alert.labels) LABEL_TO_ALERT.set(label, alert);

export function alertForLabel(label) {
  return LABEL_TO_ALERT.get(label);
}
