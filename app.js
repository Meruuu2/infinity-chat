'use strict';

// ================================================
// LOCAL DB MOCK  (in-memory fallback — mirrors server.js localDbMock)
// ================================================
const localDbMock = {
  users:    [],
  messages: [],
  groups:   [],

  _nextId(prefix) { return prefix + Math.random().toString(36).substr(2, 8); },

  findUser(username) {
    return this.users.find(u => u.username.toLowerCase() === username.toLowerCase()) || null;
  },
  getAllUsers() {
    return this.users.map(u => ({
      username: u.username,
      avatar:   u.avatar,
      fullName: u.fullName || '',
      bio:      u.bio      || '',
      about:    u.about    || '',
    }));
  },
  createUser(username, password, avatar, fullName, bio, about) {
    const user = {
      _id:      this._nextId('u_'),
      username,
      password,
      avatar:   avatar || `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(username)}`,
      fullName: fullName || '',
      bio:      bio      || '',
      about:    about    || '',
      createdAt: new Date(),
    };
    this.users.push(user);
    return user;
  },
  getMessages(roomId, limit = 60) {
    return this.messages.filter(m => m.roomId === roomId).slice(-limit);
  },
  saveMessage(username, avatar, content, roomId, type = 'chat') {
    const msg = {
      _id:       this._nextId('m_'),
      username, avatar, content,
      roomId, type,
      timestamp: new Date(),
    };
    this.messages.push(msg);
    return msg;
  },
  createGroup(name, creator, members) {
    const grp = {
      _id:     this._nextId('g_'),
      name, creator,
      members: [...new Set([creator, ...members])],
      avatar:  `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(name)}`,
      createdAt: new Date(),
    };
    this.groups.push(grp);
    return grp;
  },
  getGroupsForUser(username) {
    return this.groups.filter(g => g.members.includes(username));
  },
  updateGroupMembers(groupId, members) {
    const g = this.groups.find(g => g._id === groupId);
    if (!g) return null;
    g.members = [...new Set([g.creator, ...members])];
    return g;
  },
  removeUserFromGroup(groupId, username) {
    const g = this.groups.find(g => g._id === groupId);
    if (!g) return null;
    g.members = g.members.filter(m => m !== username);
    return g;
  },
};

// Pre-seed demo account
localDbMock.createUser(
  'demo', 'demo123',
  'https://api.dicebear.com/7.x/bottts/svg?seed=demo',
  'Demo User', 'Just exploring 👋',
  'This is the built-in demo account. Register your own to try messaging!'
);

// ================================================
// AVATAR PRESETS
// ================================================
const AVATAR_SEEDS = ['Leo','Luna','Milo','Oliver','Zara','Kai','River','Nova','Finn','Sky'];
let selectedAvatarUrl = `https://api.dicebear.com/7.x/bottts/svg?seed=${AVATAR_SEEDS[0]}`;

// ================================================
// APP STATE
// ================================================
let currentUser  = null;
let activeRoomId = 'lounge';
let allUsers     = [];
let allGroups    = [];
let unreadCounts = {};
let socket       = null;

// ================================================
// DOM REFS
// ================================================
const authView       = document.getElementById('auth-view');
const chatView       = document.getElementById('chat-view');
const authErrorBox   = document.getElementById('auth-error-box');
const authSubmitBtn  = document.getElementById('auth-submit-btn');
const registerFields = document.getElementById('register-fields');
const avatarGrid     = document.getElementById('avatar-grid');
const chatBox        = document.getElementById('chat-box');
const msgInput       = document.getElementById('msg-input');
const sendBtn        = document.getElementById('send-btn');
const wsDot          = document.getElementById('ws-dot');
const wsLabel        = document.getElementById('ws-label');
const chatTitle      = document.getElementById('chat-title');
const chatSubtitle   = document.getElementById('chat-subtitle');
const chatActions    = document.getElementById('chat-actions');
const btnManage      = document.getElementById('btn-manage');
const roomsList      = document.getElementById('rooms-list');
const dmsList        = document.getElementById('dms-list');
const notifBanner    = document.getElementById('notification-banner');
const notifText      = document.getElementById('notif-text');

// ================================================
// INIT
// ================================================
function initApp() {
  buildAvatarGrid();

  const raw = localStorage.getItem('ic_user');
  if (raw) {
    try {
      const saved  = JSON.parse(raw);
      const found  = localDbMock.findUser(saved.username);
      if (found) {
        currentUser = {
          username: found.username,
          avatar:   found.avatar,
          fullName: found.fullName,
          bio:      found.bio,
          about:    found.about,
        };
        enterChatView();
        return;
      }
    } catch (e) { /* ignore */ }
  }
  authView.style.display = 'flex';
}

function buildAvatarGrid() {
  avatarGrid.innerHTML = '';
  AVATAR_SEEDS.forEach((seed, i) => {
    const div = document.createElement('div');
    div.className = `avatar-option${i === 0 ? ' selected' : ''}`;
    div.onclick = () => pickAvatar(seed, div);
    div.innerHTML = `<img src="https://api.dicebear.com/7.x/bottts/svg?seed=${seed}" alt="${seed}" loading="lazy">`;
    avatarGrid.appendChild(div);
  });
}

function pickAvatar(seed, el) {
  document.querySelectorAll('.avatar-option').forEach(o => o.classList.remove('selected'));
  el.classList.add('selected');
  selectedAvatarUrl = `https://api.dicebear.com/7.x/bottts/svg?seed=${seed}`;
}

// ================================================
// AUTH
// ================================================
function switchTab(tab) {
  const isLogin = tab === 'login';
  document.getElementById('tab-login').classList.toggle('active', isLogin);
  document.getElementById('tab-register').classList.toggle('active', !isLogin);
  document.getElementById('auth-subtitle').textContent = isLogin
    ? 'Enter credentials to join the lounge'
    : 'Create your account to get started';
  registerFields.style.display = isLogin ? 'none' : 'flex';
  authSubmitBtn.textContent = isLogin ? 'Sign In' : 'Create Account';
  authErrorBox.style.display = 'none';
  document.getElementById('auth-fullname').required = !isLogin;
}

function handleAuthSubmit(e) {
  e.preventDefault();
  const isLogin  = document.getElementById('tab-login').classList.contains('active');
  const username = document.getElementById('auth-username').value.trim();
  const password = document.getElementById('auth-password').value;

  authErrorBox.style.display = 'none';
  authSubmitBtn.disabled = true;
  authSubmitBtn.textContent = isLogin ? 'Signing in…' : 'Creating account…';

  setTimeout(() => {
    try {
      if (isLogin) {
        const user = localDbMock.findUser(username);
        if (!user) throw new Error('Username not found.');
        if (user.password !== password) throw new Error('Incorrect password.');
        currentUser = { username: user.username, avatar: user.avatar, fullName: user.fullName, bio: user.bio, about: user.about };
      } else {
        if (username.length < 3 || username.length > 15) throw new Error('Username must be 3–15 characters.');
        if (localDbMock.findUser(username)) throw new Error('Username is already taken.');
        if (password.length < 6) throw new Error('Password must be at least 6 characters.');
        const fullName = document.getElementById('auth-fullname').value.trim();
        const bio      = document.getElementById('auth-bio').value.trim();
        const about    = document.getElementById('auth-about').value.trim();
        const newUser  = localDbMock.createUser(username, password, selectedAvatarUrl, fullName, bio, about);
        currentUser    = { username: newUser.username, avatar: newUser.avatar, fullName, bio, about };
      }
      localStorage.setItem('ic_user', JSON.stringify({ username: currentUser.username }));
      enterChatView();
    } catch (err) {
      authErrorBox.textContent = err.message;
      authErrorBox.style.display = 'block';
      authSubmitBtn.disabled = false;
      authSubmitBtn.textContent = isLogin ? 'Sign In' : 'Create Account';
    }
  }, 260);
}

// ================================================
// CHAT VIEW ENTRY / EXIT
// ================================================
function enterChatView() {
  authView.style.display = 'none';
  chatView.style.display = 'flex';

  const stored = localDbMock.findUser(currentUser.username);
  if (stored) {
    currentUser.avatar   = stored.avatar;
    currentUser.fullName = stored.fullName;
    currentUser.bio      = stored.bio;
    currentUser.about    = stored.about;
  }

  document.getElementById('my-avatar').src              = currentUser.avatar || avatarFallback(currentUser.username);
  document.getElementById('my-name').textContent        = currentUser.username;
  document.getElementById('my-fullname').textContent    = currentUser.fullName || '';
  document.getElementById('my-bio').textContent         = currentUser.bio      || '';

  refreshLists();
  simulateConnection();
  switchRoom('lounge');
}

function handleLogout() {
  if (socket) { socket.close(); socket = null; }
  localStorage.removeItem('ic_user');
  currentUser  = null;
  activeRoomId = 'lounge';
  unreadCounts = {};
  allUsers     = [];
  allGroups    = [];

  document.getElementById('auth-username').value = '';
  document.getElementById('auth-password').value = '';
  document.getElementById('auth-fullname').value = '';
  document.getElementById('auth-bio').value      = '';
  document.getElementById('auth-about').value    = '';
  authSubmitBtn.disabled = false;
  authSubmitBtn.textContent = 'Sign In';
  switchTab('login');

  chatView.style.display = 'none';
  authView.style.display = 'flex';
}

// ================================================
// SIMULATED CONNECTION (localDbMock mode)
// ================================================
function simulateConnection() {
  wsDot.className     = 'pulse-dot reconnecting';
  wsLabel.textContent = 'Connecting…';
  msgInput.disabled   = true;
  sendBtn.disabled    = true;

  setTimeout(() => {
    wsDot.className     = 'pulse-dot connected';
    wsLabel.textContent = 'Live';
    msgInput.disabled   = false;
    sendBtn.disabled    = false;
    appendSystemMsg('Connected to Infinity Chat.');
  }, 700);
}

// ================================================
// LISTS
// ================================================
function refreshLists() {
  allUsers  = localDbMock.getAllUsers();
  allGroups = localDbMock.getGroupsForUser(currentUser.username);
  renderRooms();
  renderDMs();
}

function renderRooms() {
  roomsList.innerHTML = '';
  roomsList.appendChild(makeRoomItem('lounge', null, '💬', 'Lounge Chat', unreadCounts['lounge'] || 0));
  allGroups.forEach(g => {
    const roomId = `group_${g._id}`;
    roomsList.appendChild(makeRoomItem(roomId, g.avatar, null, g.name, unreadCounts[roomId] || 0));
  });
}

function renderDMs() {
  dmsList.innerHTML = '';
  // Self (Saved Notes) — always first
  const selfId = selfDmId();
  dmsList.appendChild(makeRoomItem(selfId, currentUser.avatar, null, currentUser.username, unreadCounts[selfId] || 0, true));
  // Everyone else
  allUsers
    .filter(u => u.username !== currentUser.username)
    .forEach(u => {
      const dmId = dmRoomId(u.username);
      dmsList.appendChild(makeRoomItem(dmId, u.avatar, null, u.username, unreadCounts[dmId] || 0, false));
    });
}

function makeRoomItem(roomId, avatarSrc, emoji, label, unread, isSelf = false) {
  const div = document.createElement('div');
  div.className = `room-item${activeRoomId === roomId ? ' active' : ''}`;
  div.onclick   = () => switchRoom(roomId);

  let iconHtml;
  if (emoji) {
    iconHtml = `<div class="room-badge">${emoji}</div>`;
  } else {
    const src = avatarSrc || avatarFallback(label);
    iconHtml  = `<div class="av-wrap">
      <img src="${src}" class="room-avatar" alt="${label}">
      ${isSelf ? '' : `<span class="online-dot off"></span>`}
    </div>`;
  }

  const badgeHtml   = unread ? `<span class="unread-badge">${unread}</span>` : '';
  const selfTagHtml = isSelf ? `<span class="self-tag">Notes</span>` : '';

  div.innerHTML = `${iconHtml}
    <span class="room-name">${label}</span>
    ${badgeHtml}${selfTagHtml}`;
  return div;
}

// ================================================
// SWITCH ROOM
// ================================================
function switchRoom(roomId) {
  activeRoomId = roomId;
  if (unreadCounts[roomId]) unreadCounts[roomId] = 0;

  chatBox.innerHTML = '';
  chatActions.style.display = 'none';

  if (roomId === 'lounge') {
    chatTitle.textContent    = 'Lounge Chat';
    chatSubtitle.textContent = 'Public room · everyone';

  } else if (roomId === selfDmId()) {
    chatTitle.textContent    = '📝 Saved Notes';
    chatSubtitle.textContent = 'Your private notepad — only you can see this';

  } else if (roomId.startsWith('dm_')) {
    const parts      = roomId.slice(3).split('_');
    const otherName  = parts.find(p => p !== currentUser.username) || parts[0];
    chatTitle.textContent    = `@${otherName}`;
    chatSubtitle.textContent = 'Direct message · private';

  } else if (roomId.startsWith('group_')) {
    const gid   = roomId.replace('group_', '');
    const group = allGroups.find(g => g._id === gid);
    chatTitle.textContent    = group ? group.name : 'Group';
    chatSubtitle.textContent = group ? `${group.members.length} members` : 'Group chat';
    chatActions.style.display = 'flex';
    btnManage.style.display   = (group && group.creator === currentUser.username) ? 'inline-flex' : 'none';
  }

  const history = localDbMock.getMessages(roomId);
  if (history.length === 0) {
    chatBox.innerHTML = `<div class="chat-empty">
      <div class="empty-icon">💬</div>
      <p>No messages yet</p>
      <span>Be the first to say something!</span>
    </div>`;
  } else {
    history.forEach(m => {
      if (m.type === 'system') appendSystemMsg(m.content);
      else appendChatMsg(m);
    });
  }

  renderRooms();
  renderDMs();
}

// ================================================
// MESSAGING
// ================================================
function handleSend(e) {
  e.preventDefault();
  const text = msgInput.value.trim();
  if (!text || !currentUser) return;

  const msg = localDbMock.saveMessage(
    currentUser.username,
    currentUser.avatar,
    text,
    activeRoomId,
    'chat'
  );

  const empty = chatBox.querySelector('.chat-empty');
  if (empty) empty.remove();

  appendChatMsg(msg);
  msgInput.value = '';
}

function appendChatMsg(payload) {
  const empty = chatBox.querySelector('.chat-empty');
  if (empty) empty.remove();

  const isMe  = payload.username === currentUser.username;
  const div   = document.createElement('div');
  div.className = `msg-wrap ${isMe ? 'me' : 'other'}`;

  const ts   = new Date(payload.timestamp);
  const time = isNaN(ts) ? '' : ts.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const src  = payload.avatar || avatarFallback(payload.username);

  div.innerHTML = `
    <img src="${src}" class="msg-av" alt="${payload.username}">
    <div class="msg-body">
      <div class="msg-meta">
        <span class="msg-sender">${payload.username}</span>
        <span class="msg-time">${time}</span>
      </div>
      <div class="msg-bubble"><span class="msg-txt"></span></div>
    </div>`;

  div.querySelector('.msg-txt').textContent = payload.content;
  chatBox.appendChild(div);
  chatBox.scrollTop = chatBox.scrollHeight;
}

function appendSystemMsg(text) {
  const div = document.createElement('div');
  div.className   = 'msg-system';
  div.textContent = text;
  chatBox.appendChild(div);
  chatBox.scrollTop = chatBox.scrollHeight;
}

// ================================================
// GROUPS
// ================================================
function openCreateGroupModal() {
  document.getElementById('grp-name').value = '';
  const box = document.getElementById('create-members-box');
  box.innerHTML = '';
  localDbMock.getAllUsers()
    .filter(u => u.username !== currentUser.username)
    .forEach(u => box.appendChild(makeMemberRow(u, 'new_member', false)));
  document.getElementById('modal-create').classList.add('open');
}
function closeCreateModal() { document.getElementById('modal-create').classList.remove('open'); }

function handleCreateGroup(e) {
  e.preventDefault();
  const name = document.getElementById('grp-name').value.trim();
  if (!name) return;
  const checked = document.querySelectorAll('#create-members-box input[name="new_member"]:checked');
  const members = Array.from(checked).map(c => c.value);
  if (!members.length) { alert('Select at least one member.'); return; }
  const grp = localDbMock.createGroup(name, currentUser.username, members);
  localDbMock.saveMessage('System', '', `Group "${name}" was created.`, `group_${grp._id}`, 'system');
  closeCreateModal();
  refreshLists();
  switchRoom(`group_${grp._id}`);
}

function openManageModal() {
  if (!activeRoomId.startsWith('group_')) return;
  const gid   = activeRoomId.replace('group_', '');
  const group = allGroups.find(g => g._id === gid);
  if (!group) return;
  const box = document.getElementById('manage-members-box');
  box.innerHTML = '';
  localDbMock.getAllUsers()
    .filter(u => u.username !== currentUser.username)
    .forEach(u => box.appendChild(makeMemberRow(u, 'manage_member', group.members.includes(u.username))));
  document.getElementById('modal-manage').classList.add('open');
}
function closeManageModal() { document.getElementById('modal-manage').classList.remove('open'); }

function handleUpdateMembers(e) {
  e.preventDefault();
  const gid     = activeRoomId.replace('group_', '');
  const checked = document.querySelectorAll('#manage-members-box input[name="manage_member"]:checked');
  const members = Array.from(checked).map(c => c.value);
  localDbMock.updateGroupMembers(gid, members);
  closeManageModal();
  refreshLists();
  switchRoom(activeRoomId);
}

function leaveGroup() {
  if (!activeRoomId.startsWith('group_')) return;
  if (!confirm('Leave this group?')) return;
  localDbMock.removeUserFromGroup(activeRoomId.replace('group_', ''), currentUser.username);
  refreshLists();
  switchRoom('lounge');
}

function makeMemberRow(user, inputName, checked) {
  const div = document.createElement('div');
  div.className = 'member-row';
  div.innerHTML = `<label class="member-label">
    <input type="checkbox" name="${inputName}" value="${user.username}" ${checked ? 'checked' : ''}>
    <img src="${user.avatar || avatarFallback(user.username)}" class="member-av" alt="${user.username}">
    <span class="member-name">${user.username}</span>
  </label>`;
  return div;
}

// ================================================
// NOTIFICATIONS
// ================================================
function triggerAlert(msg) {
  notifText.textContent = msg;
  notifBanner.classList.add('visible');
  setTimeout(closeNotification, 7000);
}
function closeNotification() { notifBanner.classList.remove('visible'); }

// ================================================
// HELPERS
// ================================================
function avatarFallback(seed) {
  return `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(seed)}`;
}
function selfDmId() {
  return `dm_${currentUser.username}_${currentUser.username}`;
}
function dmRoomId(other) {
  return `dm_${[currentUser.username, other].sort().join('_')}`;
}

// ================================================
// BOOT
// ================================================
initApp();