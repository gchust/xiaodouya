import type { Catalog } from '../zh';

export const family: Catalog['family'] = {
  cantRead: "Can't read this right now. Check again when online.",
  pendingWarn: (records, and, files) =>
    // 不用 that haven't / they：只有 1 条时读成 “1 record that haven't … they will be lost”（模拟器上看到的）。
    `You still have${records}${and}${files} not yet on the server. Signing out will lose anything that hasn't uploaded. We suggest uploading first while online (videos need Wi-Fi).`,
  pendingSpaceFullWarn: (n) =>
    `You still have ${n} ${n === 1 ? "record that hasn't" : "records that haven't"} reached the server because your family's record space is full. ${n === 1 ? 'It' : 'They'} will be lost if you sign out, and can only upload once there is room.`,
  pendingSomeWaiting: (n) =>
    ` ${n} of the records ${n === 1 ? 'is' : 'are'} waiting for record space and won't upload even when online.`,
  pendingRecords: (n) => ` ${n} ${n === 1 ? 'record' : 'records'}`,
  pendingAnd: ' and',
  pendingFiles: (n) => ` ${n} ${n === 1 ? 'file' : 'files'}`,
  signOutNote:
    'Signing out clears the data on this phone. It syncs back from the server when you sign in again.',
  signOutAnyway: 'Sign out anyway',
  cancelInviteQ: (name) => `Cancel the invite for ${name}?`,
  cancelInviteNote:
    'The invite code already sent stops working right away. You can create a new one later.',
  confirmCancelInvite: 'Cancel invite',
  title: 'Family',
  inviteSent: (role) => `Invite sent · ${role}`,
  cancelInviteA11y: (name) => `Cancel the invite for ${name}`,
  inviteA11y: 'Invite family',
  inviteLink: '+ Invite family',
  reminders: 'Reminders',
  feedReminder: 'Feeding reminder',
  feedReminderSub: "Reminds you when it's past the usual interval. Sent by this phone.",
  settings: 'Settings',
  storage: 'Storage',
  loading: 'Loading…',
  docLock: 'Fingerprint lock for documents',
  docLockSub: 'Verify with fingerprint or screen lock before opening documents',
  units: 'Units',
  bookBusy: 'Creating growth book…',
  exportBook: 'Export growth book',
  exportBookSub: 'Turns memories, photos and letters into a printable PDF',
  bookFailed: "Couldn't create it. Please try again later.",
  versionLine: (url) => `Xiaodouya · ${url}`,
  me: 'Me',
  unitVolume: 'Feed amount',
  unitTemp: 'Temperature',
  unitWeight: 'Weight',
  unitLength: 'Length',
  unitsNote:
    'This only changes the numbers you see. Records are always saved in metric, and family members can use different units.',
  resetUnits: (name) => `Restore ${name} default units`,
  caregiverHint: 'Can record and see everything',
  viewerHint: 'Can only see memories, photos and letters',
  adminHint: 'Can also manage family and storage',
  inviteFailed: "Couldn't create it",
  inviteSendTo: (label) =>
    `Send the invite code to ${label}. On Xiaodouya's welcome screen, choose "I have an invite code" to join. It's valid for 7 days and can be used once.`,
  sendToFamily: 'Send to family',
  inviteShare: (url, code) =>
    `Let's use Xiaodouya to record our baby's growth.\nServer: ${url}\nInvite code: ${code}\nValid for 7 days.`,
  calledPlaceholder: 'What does the baby call them?',
  createInvite: 'Create invite code',
  actionFailed: "That didn't work",
  updated: 'Updated',
  removeMember: 'Remove from family',
  removed: (name) => `Removed ${name} from the family`,
  labelSuggestions: ['Mom', 'Dad', 'Grandma', 'Grandpa', 'Aunt', 'Uncle', 'Nanny'],
  language: 'Language',
  languageSystem: 'System default',
  languageZh: '中文',
  languageEn: 'English',
  languageNote:
    'This only changes the text you see. Records, notes and names stay as they were written, and family members can use different languages.',
};
