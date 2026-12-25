// social.js — VYBE Social Layer Client
// Handles: user identity, auth modals, profile drawer, friend requests, notifications, VHOMIES list, profile setup

'use strict';

// ─── USER IDENTITY ────────────────────────────────────────────────────────────
// Persistent userId stored in localStorage (survives socket reconnects)

const VybeSocial = (() => {
  // ── Internal state ────────────────────────────────────────────────────────
  let _socket = null;
  let _userId = null;
  let _username = '';
  let _moodPref = 'hype';
  let _currentPartnerUserId = null;
  let _pendingRequestId = null;   // request we sent in the current chat
  let _notifCount = 0;
  let _drawerOpen = false;
  let _activeTab = 'profile';
  let _vhomiesList = [];
  let _requestsList = [];
  let _notifications = [];

  // Auth State
  let _accessToken = null;
  let _refreshToken = null;
  let _isLoggedIn = false;
  let _verifiedEmail = '';

  // Profile Setup State
  let _setupUsernameAvailable = false;
  let _isAvatarUploaded = false;
  let _isEmailVerified = false;
  let _usernameCheckTimeout = null;

  // ── DOM references (set after DOMContentLoaded) ────────────────────────────
  let DOM = {};

  // ─── INIT ────────────────────────────────────────────────────────────────

  function init(socket) {
    _socket = socket;

    _bindDom();
    _bindSocketEvents();
    _bindUiEvents();

    if (DOM.requestBtn) {
      _setRequestBtnState(DOM.requestBtn.dataset.state || 'idle');
    }

    // Restore session on load
    _restoreSession();
  }

  function _registerWithServer() {
    if (!_socket || !_userId) return;
    const token = _isLoggedIn ? _accessToken : null;
    if ((_socket.auth?.token || null) !== (token || null)) { _socket.auth = { token }; _socket.disconnect().connect(); return; }
    if (!_socket.connected) { if (!_socket.active) _socket.connect(); return; }

    _socket.emit('register_user', {
      userId: _userId,
      username: _username,
      moodPref: _moodPref
    });
  }

  // ─── SESSION MANAGEMENT ──────────────────────────────────────────────────

  async function _restoreSession() {
    if (new URLSearchParams(window.location.search).get('guest') === '1') { _isLoggedIn = false; _accessToken = null; _refreshToken = null; _setupGuestSession(); return; }

    _accessToken = localStorage.getItem('vybe_access_token');
    _refreshToken = localStorage.getItem('vybe_refresh_token');

    if (!_refreshToken) {
      _isLoggedIn = false;
      _setupGuestSession();
      return;
    }

    try {
      // Try to fetch profile with current access token
      const success = await _fetchUserProfileWithToken(_accessToken);
      if (success) {
        return;
      }

      // If access token failed/expired, try to refresh
      const refreshed = await _refreshAccessToken();
      if (refreshed) {
        return;
      }
    } catch (err) {
      console.error('Session restoration failed:', err);
    }

    // Fallback to guest mode
    _isLoggedIn = false;
    _setupGuestSession();
  }

  function _setupGuestSession() {
    _userId = localStorage.getItem('vybe_guest_user_id') || generateUUID();
    localStorage.setItem('vybe_guest_user_id', _userId);
    _username = localStorage.getItem('vybe_guest_username') || '';
    _moodPref = localStorage.getItem('vybe_mood_pref') || 'hype';
    _registerWithServer();
  }

  async function _fetchUserProfileWithToken(token) {
    if (!token) return false;
    try {
      const res = await fetch(vybeApiUrl('/api/auth/me'), {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (res.ok) {
        const data = await res.json();
        _userId = data.user.userId;
        _username = data.user.name;
        localStorage.setItem('vybe_user_id', _userId);
        localStorage.setItem('vybe_username', _username);

        // Check if profile setup is completed before fully logging in
        if (!data.user.profileSetupCompleted) {
          _openProfileSetupOverlay(data.user);
        } else {
          _isLoggedIn = true;
          _registerWithServer();
        }
        return true;
      }
    } catch (e) {
      console.error('Fetch profile error:', e);
    }
    return false;
  }

  async function _refreshAccessToken() {
    if (!_refreshToken) return false;
    try {
      const res = await fetch(vybeApiUrl('/api/auth/refresh'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: _refreshToken })
      });
      if (res.ok) {
        const data = await res.json();
        _accessToken = data.accessToken;
        localStorage.setItem('vybe_access_token', _accessToken);
        return await _fetchUserProfileWithToken(_accessToken);
      }
    } catch (e) {
      console.error('Refresh token error:', e);
    }
    _clearAuthTokens();
    return false;
  }

  function _clearAuthTokens() {
    localStorage.removeItem('vybe_access_token');
    localStorage.removeItem('vybe_refresh_token');
    _accessToken = null;
    _refreshToken = null;
    _isLoggedIn = false;
  }

  // Wrapper for fetch requests requiring auth
  async function fetchWithAuth(url, options = {}) {
    if (!options.headers) options.headers = {};
    if (_accessToken) {
      options.headers['Authorization'] = `Bearer ${_accessToken}`;
    }

    const resolvedUrl = window.vybeApiUrl ? window.vybeApiUrl(url) : url;
    let res = await fetch(resolvedUrl, options);

    if (res.status === 403 || res.status === 401) {
      // Access token expired, attempt to refresh
      const refreshed = await _refreshAccessToken();
      if (refreshed) {
        options.headers['Authorization'] = `Bearer ${_accessToken}`;
        res = await fetch(resolvedUrl, options);
      } else {
        _logout();
        _openAuthModal();
        throw new Error('Session expired. Please log in again.');
      }
    }

    return res;
  }

  // ─── DOM BINDING ──────────────────────────────────────────────────────────

  function _bindDom() {
    DOM = {
      profileBtn:       document.getElementById('profile-icon-btn'),
      notifBadge:       document.getElementById('profile-notif-badge'),
      drawerOverlay:    document.getElementById('profile-drawer-overlay'),
      drawer:           document.getElementById('profile-drawer'),
      drawerClose:      document.getElementById('drawer-close-btn'),
      // Tab buttons
      tabBtns:          document.querySelectorAll('.drawer-tab-btn'),
      // Tab panels
      tabProfile:       document.getElementById('drawer-tab-profile'),
      tabRequests:      document.getElementById('drawer-tab-requests'),
      tabVhomies:       document.getElementById('drawer-tab-vhomies'),
      // Profile fields
      drawerUsername:   document.getElementById('drawer-username'),
      drawerEmail:      document.getElementById('drawer-email'),
      drawerJoinDate:   document.getElementById('drawer-join-date'),
      drawerMoodPref:   document.getElementById('drawer-mood-pref'),
      drawerMatches:    document.getElementById('drawer-total-matches'),
      drawerVhomieCount:document.getElementById('drawer-vhomie-count'),
      drawerAvatar:     document.getElementById('drawer-avatar'),
      // Lists
      requestsList:     document.getElementById('requests-list'),
      vhomiesList:      document.getElementById('vhomies-list'),
      // Edit Profile
      editProfileBtn:   document.getElementById('drawer-edit-profile-btn'),
      editProfileModal: document.getElementById('edit-profile-modal'),
      editUsername:     document.getElementById('edit-profile-username'),
      editMood:         document.getElementById('edit-profile-mood'),
      editCancelBtn:    document.getElementById('edit-profile-cancel'),
      editSaveBtn:      document.getElementById('edit-profile-save'),
      // Logout
      logoutBtn:        document.getElementById('drawer-logout-btn'),
      // Request button in chat topbar
      requestBtn:       document.getElementById('vhomie-request-btn'),
      // Popup
      requestPopup:     document.getElementById('vhomie-request-popup'),
      popupUsername:    document.getElementById('popup-sender-username'),
      popupAcceptBtn:   document.getElementById('popup-accept-btn'),
      popupRejectBtn:   document.getElementById('popup-reject-btn'),
      popupCountdown:   document.getElementById('popup-countdown'),
      popupRing:        document.getElementById('popup-ring-progress'),
      // Notification toast container
      toastContainer:   document.getElementById('notif-toast-container'),

      // Authentication modal elements
      authModal:        document.getElementById('auth-modal'),
      tabLoginBtn:      document.getElementById('tab-login-btn'),
      tabSignupBtn:     document.getElementById('tab-signup-btn'),
      formLoginContent: document.getElementById('form-login-content'),
      formSignupContent:document.getElementById('form-signup-content'),
      formVerifyContent:document.getElementById('form-verify-content'),
      loginForm:        document.getElementById('login-form'),
      loginEmail:       document.getElementById('login-email'),
      loginPassword:    document.getElementById('login-password'),
      loginRemember:    document.getElementById('login-remember'),
      loginSubmitBtn:   document.getElementById('login-submit-btn'),
      signupForm:       document.getElementById('signup-form'),
      signupName:       document.getElementById('signup-name'),
      signupEmail:      document.getElementById('signup-email'),
      signupPassword:   document.getElementById('signup-password'),
      signupConfirm:    document.getElementById('signup-confirm'),
      signupSubmitBtn:  document.getElementById('signup-submit-btn'),
      strengthBar:      document.getElementById('strength-bar'),
      strengthText:     document.getElementById('strength-text'),
      confirmFeedback:  document.getElementById('confirm-feedback'),
      verifyResendBtn:  document.getElementById('verify-resend-btn'),
      verifyBackBtn:    document.getElementById('verify-back-btn'),

      // Profile Setup overlay elements
      setupOverlay:     document.getElementById('profile-setup-overlay'),
      setupForm:        document.getElementById('profile-setup-form'),
      setupAvatarInput: document.getElementById('setup-avatar-input'),
      setupAvatarPick:  document.getElementById('setup-avatar-pick-btn'),
      setupAvatarPreview:document.getElementById('setup-avatar-preview'),
      setupAvatarCooldown:document.getElementById('avatar-cooldown-text'),
      setupName:        document.getElementById('setup-name'),
      setupUsername:    document.getElementById('setup-username'),
      setupUsernameFeedback:document.getElementById('setup-username-feedback'),
      setupUsernameCooldown:document.getElementById('username-cooldown-text'),
      setupEmail:       document.getElementById('setup-email'),
      setupEmailBadge:  document.getElementById('setup-email-verified-badge'),
      setupBio:         document.getElementById('setup-bio'),
      setupBioCounter:  document.getElementById('bio-char-counter'),
      setupGender:      document.getElementById('setup-gender'),
      setupAiToggle:    document.getElementById('setup-ai-toggle'),
      setupSaveBtn:     document.getElementById('setup-save-btn'),
      setupProgressText:document.getElementById('setup-progress-text'),
      setupProgressBar: document.getElementById('setup-progress-bar'),
      setupCloseBtn:    document.getElementById('setup-close-btn'),
    };
  }

  // ─── SOCKET EVENTS ────────────────────────────────────────────────────────

  function _bindSocketEvents() {
    _socket.on('connect', () => {
      _registerWithServer();
    });

    _socket.on('user_registered', ({ userId, username, unreadCount }) => {
      if (username && !_isLoggedIn) {
        _username = username;
        localStorage.setItem('vybe_username', username);
      }
      _notifCount = unreadCount || 0;
      _updateNotifBadge();
    });

    _socket.on('username_assigned', ({ username }) => {
      if (!_isLoggedIn) {
        _username = username;
        localStorage.setItem('vybe_username', username);
        _registerWithServer();
        _updateProfileDisplay();
      }
    });

    // ── Friend request received (live popup) ──────────────────────
    _socket.on('vhomie_request_received', ({ requestId, senderId, senderUsername }) => {
      if (_isLoggedIn) {
        _showRequestPopup(requestId, senderUsername, senderId);
      }
    });

    // ── Request sent ack ──────────────────────────────────────────
    _socket.on('vhomie_request_sent', ({ requestId }) => {
      _pendingRequestId = requestId;
      _setRequestBtnState('sent');
    });

    _socket.on('vhomie_request_error', ({ message }) => {
      _setRequestBtnState('idle');
      _showToast('⚠️ ' + message, 'error');
    });

    // ── Request accepted / rejected ───────────────────────────────
    _socket.on('vhomie_request_accepted', ({ requestId, partnerId, partnerUsername }) => {
      _pendingRequestId = null;
      _setRequestBtnState('vhomies');
      _showToast(`🎉 You and ${partnerUsername} are now VHOMIES!`, 'success');
      _refreshProfile();
    });

    _socket.on('vhomie_request_rejected', ({ requestId }) => {
      if (_pendingRequestId === requestId) {
        _pendingRequestId = null;
        _setRequestBtnState('idle');
      }
    });

    // ── Notification push ─────────────────────────────────────────
    _socket.on('notification', (notif) => {
      _notifCount = notif.unreadCount || _notifCount + 1;
      _updateNotifBadge();
      _notifications.unshift(notif);
      _showToast(notif.text || notif.content, 'info');
    });

    // ── Profile data response ─────────────────────────────────────
    _socket.on('profile_data', ({ user, vhomies, pendingRequests, unreadCount }) => {
      if (user) {
        if (!_isLoggedIn) {
          _username = user.username;
          _moodPref = user.moodPref;
        }
        _updateProfileDisplay(user);
      }
      _vhomiesList = vhomies || [];
      _requestsList = pendingRequests || [];
      _notifCount = unreadCount || 0;
      _updateNotifBadge();
      _renderVhomiesList();
      _renderRequestsList();
    });

    // ── VHOMIE presence ───────────────────────────────────────────
    _socket.on('vhomie_online', ({ userId, username }) => {
      const v = _vhomiesList.find(v => v.userId === userId);
      if (v) { v.online = true; _renderVhomiesList(); }
    });
    _socket.on('vhomie_offline', ({ userId, lastSeen }) => {
      const v = _vhomiesList.find(v => v.userId === userId);
      if (v) { v.online = false; v.lastSeen = lastSeen; _renderVhomiesList(); }
    });

    // ── New match — reset request button ─────────────────────────
    _socket.on('match_found', ({ partnerUserId }) => {
      _currentPartnerUserId = partnerUserId || null;
      _pendingRequestId = null;
      _setRequestBtnState('idle');
    });
  }

  // ─── UI EVENTS ────────────────────────────────────────────────────────────

  function _bindUiEvents() {
    // Profile button: open drawer directly (auth modal is hidden per configuration)
    DOM.profileBtn?.addEventListener('click', () => {
      openDrawer();
    });

    DOM.drawerClose?.addEventListener('click', closeDrawer);
    DOM.drawerOverlay?.addEventListener('click', (e) => {
      if (e.target === DOM.drawerOverlay) closeDrawer();
    });

    // ESC key closes drawer and auth modal on desktop
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (_drawerOpen) closeDrawer();
        _closeAuthModal();
      }
    });

    // Swipe-right closes drawer on mobile
    let touchStartX = 0;
    let touchStartY = 0;

    DOM.drawer?.addEventListener('touchstart', (e) => {
      touchStartX = e.changedTouches[0].clientX;
      touchStartY = e.changedTouches[0].clientY;
    }, { passive: true });

    DOM.drawer?.addEventListener('touchend', (e) => {
      const touchEndX = e.changedTouches[0].clientX;
      const touchEndY = e.changedTouches[0].clientY;
      const diffX = touchEndX - touchStartX;
      const diffY = touchEndY - touchStartY;

      if (diffX > 60 && Math.abs(diffX) > Math.abs(diffY) * 1.5) {
        closeDrawer();
      }
    }, { passive: true });

    // Tab switching
    DOM.tabBtns?.forEach(btn => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // Edit Profile Modal -> Opens the premium AI Profile Setup Overlay
    DOM.editProfileBtn?.addEventListener('click', async () => {
      try {
        const res = await fetchWithAuth('/api/auth/me');
        if (res.ok) {
          const data = await res.json();
          _openProfileSetupOverlay(data.user);
        } else {
          _showToast('Failed to load profile details.', 'error');
        }
      } catch (err) {
        console.error('Edit profile load error:', err);
        _showToast('Failed to load profile details.', 'error');
      }
    });

    DOM.editCancelBtn?.addEventListener('click', () => {
      DOM.editProfileModal?.classList.remove('show');
    });

    DOM.editSaveBtn?.addEventListener('click', async () => {
      const newUsername = DOM.editUsername?.value.trim();
      const newMood = DOM.editMood?.value;

      if (!newUsername || newUsername.length < 3) {
        _showToast('Username must be at least 3 characters', 'error');
        return;
      }
      
      const btn = DOM.editSaveBtn;
      btn.textContent = 'Saving...';
      btn.disabled = true;

      try {
        const res = await fetchWithAuth(`/api/social/user/${_userId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: newUsername, moodPreference: newMood })
        });
        
        if (!res.ok) {
          const errData = await res.json();
          throw new Error(errData.error || 'Failed to update profile');
        }

        _username = newUsername;
        _moodPref = newMood;
        if (!_isLoggedIn) {
          localStorage.setItem('vybe_username', _username);
          localStorage.setItem('vybe_mood_pref', _moodPref);
        }
        
        _refreshProfile();
        DOM.editProfileModal?.classList.remove('show');
        _showToast('Profile updated successfully!', 'success');
      } catch (err) {
        _showToast(err.message, 'error');
      } finally {
        btn.textContent = 'Save';
        btn.disabled = false;
      }
    });

    // Logout button
    DOM.logoutBtn?.addEventListener('click', _logout);

    // Request button in chat
    DOM.requestBtn?.addEventListener('click', sendVhomieRequest);

    // Popup buttons
    DOM.popupAcceptBtn?.addEventListener('click', () => {
      const reqId = DOM.requestPopup?.dataset.requestId;
      if (!reqId) return;
      _socket.emit('respond_vhomie_request', { requestId: reqId, action: 'accept' });
      _hideRequestPopup();
    });

    DOM.popupRejectBtn?.addEventListener('click', () => {
      const reqId = DOM.requestPopup?.dataset.requestId;
      if (!reqId) return;
      _socket.emit('respond_vhomie_request', { requestId: reqId, action: 'reject' });
      _hideRequestPopup();
    });

    // Auth modal events
    DOM.authModal?.addEventListener('click', (e) => {
      if (e.target === DOM.authModal) _closeAuthModal();
    });

    DOM.tabLoginBtn?.addEventListener('click', () => _switchAuthTab('login'));
    DOM.tabSignupBtn?.addEventListener('click', () => _switchAuthTab('signup'));

    // Signup validation triggers
    DOM.signupName?.addEventListener('input', _validateSignupForm);
    DOM.signupEmail?.addEventListener('input', _validateSignupForm);
    DOM.signupPassword?.addEventListener('input', () => {
      const val = DOM.signupPassword.value;
      _updatePasswordStrength(val);
      _validateSignupForm();
    });

    const signupPwdToggle = document.getElementById('signup-password-toggle');
    if (signupPwdToggle && DOM.signupPassword) {
      signupPwdToggle.addEventListener('click', () => {
        const type = DOM.signupPassword.getAttribute('type') === 'password' ? 'text' : 'password';
        DOM.signupPassword.setAttribute('type', type);
        const svg = signupPwdToggle.querySelector('svg');
        if (type === 'text') {
          svg.innerHTML = '<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path><line x1="1" y1="1" x2="23" y2="23"></line>';
        } else {
          svg.innerHTML = '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle>';
        }
      });
    }

    // Forms submissions
    DOM.signupForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = DOM.signupName?.value.trim();
      const email = DOM.signupEmail?.value.trim();
      const password = DOM.signupPassword?.value;

      DOM.signupSubmitBtn.innerHTML = '<span class="auth-spinner"></span> Creating Account...';
      DOM.signupSubmitBtn.disabled = true;

      try {
        const res = await fetch(vybeApiUrl('/api/auth/signup'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, email, password })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.message || 'Failed to create account.');
        
        _verifiedEmail = email;
        _switchAuthTab('verify');
        _showToast('Verification URL logged in console! Check server logs.', 'success');

        if (data.verificationToken) {
          const debugContainer = document.getElementById('debug-verify-container');
          const debugLink = document.getElementById('debug-verify-link');
          if (debugContainer && debugLink) {
            debugLink.href = vybeApiUrl(`/api/auth/verify?token=${data.verificationToken}`);
            debugContainer.style.display = 'block';
          }
        }
      } catch (err) {
        _showToast('⚠️ ' + err.message, 'error');
        _validateSignupForm();
      } finally {
        if (DOM.signupSubmitBtn) {
          DOM.signupSubmitBtn.innerHTML = 'Create Account';
        }
      }
    });

    DOM.loginForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = DOM.loginEmail?.value.trim();
      const password = DOM.loginPassword?.value;
      const rememberMe = DOM.loginRemember?.checked || false;

      DOM.loginSubmitBtn.innerHTML = '<span class="auth-spinner"></span> Logging in...';
      DOM.loginSubmitBtn.disabled = true;

      try {
        const res = await fetch(vybeApiUrl('/api/auth/login'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password, rememberMe })
        });
        const data = await res.json();
        
        if (!res.ok) {
          if (data.error === 'email_not_verified') {
            _verifiedEmail = email;
            _switchAuthTab('verify');
          }
          throw new Error(data.message || 'Login failed.');
        }

        _accessToken = data.accessToken;
        _refreshToken = data.refreshToken;
        localStorage.setItem('vybe_access_token', _accessToken);
        localStorage.setItem('vybe_refresh_token', _refreshToken);

        _userId = data.user.userId;
        _username = data.user.name;
        localStorage.setItem('vybe_user_id', _userId);
        localStorage.setItem('vybe_username', _username);

        _isLoggedIn = true;
        _closeAuthModal();

        // Check if profile setup is required
        if (!data.user.profileSetupCompleted) {
          _openProfileSetupOverlay(data.user);
        } else {
          _registerWithServer();
          openDrawer();
          _showToast(`Welcome back, ${data.user.name}! 👋`, 'success');
        }
      } catch (err) {
        _showToast('⚠️ ' + err.message, 'error');
      } finally {
        if (DOM.loginSubmitBtn) {
          DOM.loginSubmitBtn.innerHTML = 'Login';
          DOM.loginSubmitBtn.disabled = false;
        }
      }
    });

    // Verification Resend
    DOM.verifyResendBtn?.addEventListener('click', async () => {
      if (!_verifiedEmail) return;
      DOM.verifyResendBtn.disabled = true;
      DOM.verifyResendBtn.textContent = 'Sending...';

      try {
        const res = await fetch(vybeApiUrl('/api/auth/resend-verification'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: _verifiedEmail })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.message);
        _showToast('Verification URL logged in console! Check server logs.', 'success');
      } catch (err) {
        _showToast('⚠️ ' + err.message, 'error');
      } finally {
        DOM.verifyResendBtn.disabled = false;
        DOM.verifyResendBtn.textContent = 'Resend Email';
      }
    });

    DOM.verifyBackBtn?.addEventListener('click', () => {
      _switchAuthTab('login');
    });

    // Profile Setup UI Listeners
    DOM.setupAvatarPick?.addEventListener('click', () => {
      DOM.setupAvatarInput?.click();
    });

    DOM.setupAvatarInput?.addEventListener('change', handleAvatarChange);

    DOM.setupName?.addEventListener('input', () => {
      _validateSetupForm();
      updateProgress();
    });

    DOM.setupUsername?.addEventListener('input', handleUsernameInput);

    DOM.setupBio?.addEventListener('input', (e) => {
      const val = e.target.value;
      if (DOM.setupBioCounter) DOM.setupBioCounter.textContent = `${val.length} / 150`;
      _validateSetupForm();
      updateProgress();
    });

    DOM.setupGender?.addEventListener('change', () => {
      _validateSetupForm();
      updateProgress();
    });

    DOM.setupForm?.addEventListener('submit', handleProfileSetupSubmit);

    DOM.setupCloseBtn?.addEventListener('click', () => {
      if (DOM.setupOverlay) DOM.setupOverlay.style.display = 'none';
    });

    window.addEventListener('resize', () => {
      if (DOM.requestBtn) {
        _setRequestBtnState(DOM.requestBtn.dataset.state || 'idle');
      }
    });
  }

  // ─── AUTH MODAL UI ACTIONS ───────────────────────────────────────────────

  function _openAuthModal() {
    // Auth modal interface is preserved in codebase for future use but hidden currently
    _hideRequestPopup();
    return;
    // DOM.authModal?.classList.add('show');
    // _switchAuthTab('login');
  }

  function _closeAuthModal() {
    DOM.authModal?.classList.remove('show');
  }

  function _switchAuthTab(tab) {
    const debugContainer = document.getElementById('debug-verify-container');
    if (debugContainer) debugContainer.style.display = 'none';

    if (tab === 'login') {
      DOM.tabLoginBtn?.classList.add('active');
      DOM.tabSignupBtn?.classList.remove('active');
      if (DOM.formLoginContent) DOM.formLoginContent.style.display = 'block';
      if (DOM.formSignupContent) DOM.formSignupContent.style.display = 'none';
      if (DOM.formVerifyContent) DOM.formVerifyContent.style.display = 'none';
      DOM.loginForm?.reset();
    } else if (tab === 'signup') {
      DOM.tabLoginBtn?.classList.remove('active');
      DOM.tabSignupBtn?.classList.add('active');
      if (DOM.formLoginContent) DOM.formLoginContent.style.display = 'none';
      if (DOM.formSignupContent) DOM.formSignupContent.style.display = 'block';
      if (DOM.formVerifyContent) DOM.formVerifyContent.style.display = 'none';
      if (DOM.formVerifyContent) DOM.formVerifyContent.style.display = 'none';
      DOM.signupForm?.reset();
      _updatePasswordStrength('');
    } else if (tab === 'verify') {
      if (DOM.formLoginContent) DOM.formLoginContent.style.display = 'none';
      if (DOM.formSignupContent) DOM.formSignupContent.style.display = 'none';
      if (DOM.formVerifyContent) DOM.formVerifyContent.style.display = 'block';
    }
  }

  // Password strength validation UI
  function _checkPasswordStrength(password) {
    if (!password) return { score: 0, label: 'Weak', class: 'weak' };
    
    let score = 0;
    if (password.length >= 8) score++;
    if (/[A-Z]/.test(password)) score++;
    if (/[a-z]/.test(password)) score++;
    if (/[0-9]/.test(password)) score++;
    if (/[!@#$%^&*(),.?":{}|<>]/.test(password)) score++;

    if (score < 3) {
      return { score, label: 'Weak', class: 'weak' };
    } else if (score < 5) {
      return { score, label: 'Medium', class: 'medium' };
    } else {
      return { score, label: 'Strong', class: 'strong' };
    }
  }

  // Password strength meter
  function _updatePasswordStrength(password) {
    if (!DOM.strengthBar || !DOM.strengthText) return;
    
    const strength = _checkPasswordStrength(password);
    DOM.strengthBar.className = 'strength-bar ' + strength.class;
    DOM.strengthText.textContent = strength.label;
    DOM.strengthText.className = 'strength-text ' + strength.class;
  }

  // Confirm password live matching feedback removed

  // Auth signup validation check
  function _validateSignupForm() {
    if (!DOM.signupSubmitBtn) return;
    
    const name = DOM.signupName?.value.trim() || '';
    const email = DOM.signupEmail?.value.trim() || '';
    const password = DOM.signupPassword?.value || '';

    const isNameValid = name.length >= 3 && name.length <= 30;
    const isEmailValid = validateEmail(email);
    const isPasswordValid = validatePassword(password);

    DOM.signupSubmitBtn.disabled = !(isNameValid && isEmailValid && isPasswordValid);
  }

  // Regex validations
  function validateEmail(email) {
    const re = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return re.test(String(email).toLowerCase());
  }

  function validatePassword(password) {
    if (!password || password.length < 8) return false;
    const hasUpper = /[A-Z]/.test(password);
    const hasLower = /[a-z]/.test(password);
    const hasDigit = /[0-9]/.test(password);
    const hasSpecial = /[!@#$%^&*(),.?":{}|<>]/.test(password);
    return hasUpper && hasLower && hasDigit && hasSpecial;
  }

  // ─── PROFILE SETUP UI FUNCTIONS ──────────────────────────────────────────

  function _openProfileSetupOverlay(user) {
    if (DOM.setupOverlay) DOM.setupOverlay.style.display = 'flex';

    if (DOM.setupCloseBtn) {
      DOM.setupCloseBtn.style.display = user.profileSetupCompleted ? 'block' : 'none';
    }
    
    _isEmailVerified = user.emailVerified;
    _isAvatarUploaded = !!user.avatar && !user.avatar.includes('placehold.co') && user.avatar !== 'V' && !user.avatar.startsWith('data:');

    if (DOM.setupName) DOM.setupName.value = user.name || "";
    if (DOM.setupEmail) DOM.setupEmail.value = user.email || "";
    if (DOM.setupUsername) DOM.setupUsername.value = user.username || "";
    if (DOM.setupBio) {
      DOM.setupBio.value = user.bio || "";
      if (DOM.setupBioCounter) DOM.setupBioCounter.textContent = `${DOM.setupBio.value.length} / 150`;
    }
    if (DOM.setupGender) DOM.setupGender.value = user.gender || "";
    if (DOM.setupAiToggle) DOM.setupAiToggle.checked = user.aiMatchEnabled !== false;

    if (DOM.setupAvatarPreview) {
      DOM.setupAvatarPreview.src = user.avatar || "https://placehold.co/100?text=V&bg=111&clr=caff00";
    }

    if (DOM.setupEmailBadge) {
      if (user.emailVerified) {
        DOM.setupEmailBadge.textContent = '✓ Verified';
        DOM.setupEmailBadge.style.background = 'rgba(var(--primary-rgb), 0.1)';
        DOM.setupEmailBadge.style.color = 'var(--acid)';
      } else {
        DOM.setupEmailBadge.textContent = '⚠ Not Verified';
        DOM.setupEmailBadge.style.background = 'rgba(255, 77, 109, 0.1)';
        DOM.setupEmailBadge.style.color = 'var(--coral)';
      }
    }

    _setupUsernameAvailable = true; // Set default to true initially since it is assigned by server
    
    if (DOM.setupAvatarCooldown) DOM.setupAvatarCooldown.style.display = 'none';
    if (DOM.setupUsernameCooldown) DOM.setupUsernameCooldown.style.display = 'none';

    if (DOM.setupSaveBtn) {
      DOM.setupSaveBtn.textContent = user.profileSetupCompleted ? 'Save Changes' : 'Complete Setup';
    }

    _validateSetupForm();
    updateProgress();
  }

  function handleUsernameInput(e) {
    const username = e.target.value.trim();
    clearTimeout(_usernameCheckTimeout);
    
    if (DOM.setupUsernameCooldown) DOM.setupUsernameCooldown.style.display = 'none';

    if (!username || username.length < 3) {
      _setupUsernameAvailable = false;
      if (DOM.setupUsernameFeedback) {
        DOM.setupUsernameFeedback.textContent = username.length > 0 ? 'Username must be at least 3 characters.' : '';
        DOM.setupUsernameFeedback.className = 'validation-feedback invalid';
      }
      _validateSetupForm();
      updateProgress();
      return;
    }

    if (DOM.setupUsernameFeedback) {
      DOM.setupUsernameFeedback.textContent = 'Checking availability...';
      DOM.setupUsernameFeedback.className = 'validation-feedback';
    }

    _usernameCheckTimeout = setTimeout(async () => {
      try {
        const res = await fetch(vybeApiUrl(`/api/profile/check-username?username=${encodeURIComponent(username)}&excludeUserId=${_userId}`));
        const data = await res.json();
        
        if (DOM.setupUsernameFeedback) {
          DOM.setupUsernameFeedback.textContent = data.message;
          if (data.available) {
            DOM.setupUsernameFeedback.className = 'validation-feedback valid';
            _setupUsernameAvailable = true;
          } else {
            DOM.setupUsernameFeedback.className = 'validation-feedback invalid';
            _setupUsernameAvailable = false;
          }
        }
      } catch (err) {
        console.error('Username check error:', err);
      }
      _validateSetupForm();
      updateProgress();
    }, 400); // 400ms debounce
  }

  async function handleAvatarChange(e) {
    const file = e.target.files[0];
    if (!file) return;

    const formData = new FormData();
    formData.append('avatar', file);

    if (DOM.setupAvatarPick) {
      DOM.setupAvatarPick.disabled = true;
      DOM.setupAvatarPick.textContent = 'Uploading...';
    }

    if (DOM.setupAvatarCooldown) {
      DOM.setupAvatarCooldown.style.display = 'none';
    }

    try {
      const res = await fetchWithAuth('/api/profile/upload-avatar', {
        method: 'POST',
        body: formData
      });
      const data = await res.json();
      
      if (!res.ok) {
        if (data.error === 'limit_exceeded') {
          if (DOM.setupAvatarCooldown) {
            DOM.setupAvatarCooldown.textContent = `${data.title}: ${data.message} ${data.cooldown}`;
            DOM.setupAvatarCooldown.style.display = 'block';
          }
        }
        throw new Error(data.message || 'Avatar upload failed.');
      }

      if (DOM.setupAvatarPreview) {
        DOM.setupAvatarPreview.src = data.profilePicture;
      }
      _isAvatarUploaded = true;
      _showToast('Avatar updated successfully!', 'success');
      updateProgress();
    } catch (err) {
      _showToast('⚠️ ' + err.message, 'error');
    } finally {
      if (DOM.setupAvatarPick) {
        DOM.setupAvatarPick.disabled = false;
        DOM.setupAvatarPick.textContent = 'Change Picture';
      }
    }
  }

  function updateProgress() {
    let score = 0;
    
    // 1. Profile photo: 20%
    if (_isAvatarUploaded) score += 20;
    
    // 2. Username: 20%
    const username = DOM.setupUsername?.value.trim() || '';
    if (username.length >= 3 && _setupUsernameAvailable) score += 20;

    // 3. Bio: 20%
    const bio = DOM.setupBio?.value.trim() || '';
    if (bio.length > 0) score += 20;

    // 4. Gender: 20%
    const gender = DOM.setupGender?.value || '';
    if (gender.length > 0) score += 20;

    // 5. Email verification: 20%
    if (_isEmailVerified) score += 20;

    if (DOM.setupProgressText) DOM.setupProgressText.textContent = `${score}%`;
    if (DOM.setupProgressBar) DOM.setupProgressBar.style.width = `${score}%`;
  }

  function _validateSetupForm() {
    if (!DOM.setupSaveBtn) return;

    const name = DOM.setupName?.value.trim() || '';
    const username = DOM.setupUsername?.value.trim() || '';
    const email = DOM.setupEmail?.value.trim() || '';

    const isNameValid = name.length >= 3 && name.length <= 30;
    const isUsernameValid = username.length >= 3 && _setupUsernameAvailable;
    const isEmailValid = email.length > 0;

    DOM.setupSaveBtn.disabled = !(isNameValid && isUsernameValid && isEmailValid);
  }

  async function handleProfileSetupSubmit(e) {
    e.preventDefault();

    const isEditMode = DOM.setupCloseBtn && DOM.setupCloseBtn.style.display === 'block';

    const name = DOM.setupName?.value.trim();
    const username = DOM.setupUsername?.value.trim();
    const bio = DOM.setupBio?.value.trim();
    const gender = DOM.setupGender?.value;
    const aiMatchEnabled = DOM.setupAiToggle?.checked;

    if (DOM.setupSaveBtn) {
      DOM.setupSaveBtn.disabled = true;
      DOM.setupSaveBtn.textContent = 'Saving Profile...';
    }

    if (DOM.setupUsernameCooldown) DOM.setupUsernameCooldown.style.display = 'none';

    try {
      const res = await fetchWithAuth('/api/profile/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, username, bio, gender, aiMatchEnabled })
      });
      const data = await res.json();
      
      if (!res.ok) {
        if (data.error === 'limit_exceeded') {
          if (DOM.setupUsernameCooldown) {
            DOM.setupUsernameCooldown.textContent = `${data.title}: ${data.message} ${data.cooldown}`;
            DOM.setupUsernameCooldown.style.display = 'block';
          }
        }
        throw new Error(data.message || 'Profile save failed.');
      }

      _username = data.user.name;
      localStorage.setItem('vybe_username', _username);

      _isLoggedIn = true;
      _registerWithServer();
      
      if (DOM.setupOverlay) DOM.setupOverlay.style.display = 'none';
      _showToast(isEditMode ? 'Profile updated successfully!' : 'Profile setup completed successfully! Welcome to VYBE! 🚀', 'success');
    } catch (err) {
      _showToast('⚠️ ' + err.message, 'error');
    } finally {
      if (DOM.setupSaveBtn) {
        DOM.setupSaveBtn.disabled = false;
        DOM.setupSaveBtn.textContent = isEditMode ? 'Save Changes' : 'Complete Setup';
      }
    }
  }

  // ─── LOGOUT ──────────────────────────────────────────────────────────────

  function _logout() {
    _clearAuthTokens();
    closeDrawer();
    _setupGuestSession();
    _showToast('Successfully logged out', 'info');
  }

  // ─── PROFILE DRAWER ───────────────────────────────────────────────────────

  function openDrawer() {
    if (!_isLoggedIn) {
      _openAuthModal();
      return;
    }
    if (_drawerOpen) return;
    _drawerOpen = true;
    _refreshProfile();
    DOM.drawerOverlay?.classList.add('open');
    DOM.drawer?.classList.add('open');
    DOM.profileBtn?.setAttribute('aria-expanded', 'true');
    document.body.style.overflow = 'hidden';
    
    if (_notifCount > 0) {
      _socket?.emit('mark_notifications_read', { userId: _userId });
      _notifCount = 0;
      _updateNotifBadge();
    }
  }

  function closeDrawer() {
    _drawerOpen = false;
    DOM.drawerOverlay?.classList.remove('open');
    DOM.drawer?.classList.remove('open');
    DOM.profileBtn?.setAttribute('aria-expanded', 'false');
    document.body.style.overflow = '';
  }

  function switchTab(tab) {
    _activeTab = tab;
    DOM.tabBtns?.forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tab === tab);
    });
    if (DOM.tabProfile) DOM.tabProfile.style.display = tab === 'profile' ? 'block' : 'none';
    if (DOM.tabRequests) DOM.tabRequests.style.display = tab === 'requests' ? 'block' : 'none';
    if (DOM.tabVhomies) DOM.tabVhomies.style.display = tab === 'vhomies' ? 'block' : 'none';
  }

  function _refreshProfile() {
    if (!_socket || !_userId) return;
    _socket.emit('get_profile', { userId: _userId });
  }

  function _updateProfileDisplay(user) {
    const u = user || { username: _username, moodPref: _moodPref, joinDate: null, totalMatches: 0, email: '', profilePicture: null, avatar: 'V' };
    if (DOM.drawerUsername) DOM.drawerUsername.textContent = u.username || 'Anonymous';
    if (DOM.drawerEmail) DOM.drawerEmail.textContent = u.email || '';
    if (DOM.drawerJoinDate) {
      const date = u.joinDate ? new Date(u.joinDate).toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) : 'Today';
      DOM.drawerJoinDate.textContent = `Joined ${date}`;
    }
    if (DOM.drawerMoodPref) DOM.drawerMoodPref.textContent = _moodEmoji(u.moodPref) + ' ' + (u.moodPref || 'hype');
    if (DOM.drawerMatches) DOM.drawerMatches.textContent = u.totalMatches || 0;
    if (DOM.drawerVhomieCount) DOM.drawerVhomieCount.textContent = _vhomiesList.length;

    // Update avatar with initials or image URL
    if (DOM.drawerAvatar) {
      const isCustomPic = u.profilePicture || (u.avatar && !u.avatar.includes('placehold.co') && u.avatar !== 'V' && !u.avatar.startsWith('data:'));
      if (isCustomPic) {
        const picUrl = u.profilePicture || u.avatar;
        DOM.drawerAvatar.innerHTML = `<img src="${picUrl}" style="width:100%; height:100%; border-radius:50%; object-fit:cover;" />`;
      } else {
        const initial = (u.username || 'V')[0].toUpperCase();
        DOM.drawerAvatar.innerHTML = initial;
        DOM.drawerAvatar.dataset.initial = initial;
      }
    }
  }

  function _renderVhomiesList() {
    if (!DOM.vhomiesList) return;
    if (_vhomiesList.length === 0) {
      DOM.vhomiesList.innerHTML = `
        <div class="drawer-empty-state">
          <div class="drawer-empty-icon">👥</div>
          <p>No VHOMIES yet!</p>
          <span>Send a request during a chat to add someone.</span>
        </div>`;
      if (DOM.drawerVhomieCount) DOM.drawerVhomieCount.textContent = '0';
      return;
    }
    if (DOM.drawerVhomieCount) DOM.drawerVhomieCount.textContent = _vhomiesList.length;
    DOM.vhomiesList.innerHTML = _vhomiesList.map(v => {
      const isCustomPic = v.profilePicture || (v.avatar && !v.avatar.includes('placehold.co') && v.avatar !== 'V' && !v.avatar.startsWith('data:'));
      const avatarHtml = isCustomPic ? `<img src="${v.profilePicture || v.avatar}" style="width:100%; height:100%; border-radius:50%; object-fit:cover;" />` : (v.username || 'V')[0].toUpperCase();
      return `
        <div class="vhomie-card" data-user-id="${v.userId}">
          <div class="vhomie-avatar">${avatarHtml}
            <span class="vhomie-status-dot ${v.online ? 'online' : 'offline'}"></span>
          </div>
          <div class="vhomie-info">
            <div class="vhomie-name">${escHtml(v.username)}</div>
            <div class="vhomie-meta">${v.online ? '🟢 Online' : '⚫ ' + _relativeTime(v.lastSeen)}</div>
          </div>
          <button class="vhomie-chat-btn" data-user-id="${v.userId}" data-username="${escHtml(v.username)}">Chat</button>
        </div>
      `;
    }).join('');

    // Bind chat buttons
    DOM.vhomiesList.querySelectorAll('.vhomie-chat-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const uid = btn.dataset.userId;
        const uname = btn.dataset.username;
        closeDrawer();
        window.dispatchEvent(new CustomEvent('openVhomieChat', {
          detail: { partnerUserId: uid, partnerUsername: uname }
        }));
      });
    });
  }

  function _renderRequestsList() {
    if (!DOM.requestsList) return;
    const inbox = _requestsList.filter(r => r.status === 'pending' || r.status === 'expired');
    if (inbox.length === 0) {
      DOM.requestsList.innerHTML = `
        <div class="drawer-empty-state">
          <div class="drawer-empty-icon">💌</div>
          <p>No pending requests</p>
          <span>VHOMIE requests you don't respond to in time will appear here.</span>
        </div>`;
      return;
    }
    DOM.requestsList.innerHTML = inbox.map(req => {
      const isCustomPic = req.senderAvatar && !req.senderAvatar.includes('placehold.co') && req.senderAvatar !== 'V' && !req.senderAvatar.startsWith('data:');
      const avatarHtml = isCustomPic ? `<img src="${req.senderAvatar}" style="width:100%; height:100%; border-radius:50%; object-fit:cover;" />` : (req.senderUsername || 'V')[0].toUpperCase();
      return `
        <div class="request-card" data-request-id="${req.requestId}">
          <div class="request-avatar">${avatarHtml}</div>
          <div class="request-info">
            <div class="request-name">${escHtml(req.senderUsername)}</div>
            <div class="request-meta">${req.status === 'expired' ? '⏱ Timed out — still available' : '💌 Wants to be your VHOMIE'}</div>
          </div>
          <div class="request-actions">
            <button class="req-accept-btn" data-request-id="${req.requestId}">✓ Accept</button>
            <button class="req-reject-btn" data-request-id="${req.requestId}">✕</button>
          </div>
        </div>
      `;
    }).join('');

    DOM.requestsList.querySelectorAll('.req-accept-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const rid = btn.dataset.requestId;
        _socket?.emit('respond_vhomie_request', { requestId: rid, action: 'accept' });
        _requestsList = _requestsList.filter(r => r.requestId !== rid);
        _renderRequestsList();
        _showToast('🎉 VHOMIE request accepted!', 'success');
        setTimeout(_refreshProfile, 600);
      });
    });

    DOM.requestsList.querySelectorAll('.req-reject-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const rid = btn.dataset.requestId;
        _socket?.emit('respond_vhomie_request', { requestId: rid, action: 'reject' });
        _requestsList = _requestsList.filter(r => r.requestId !== rid);
        _renderRequestsList();
      });
    });
  }

  // ─── VHOMIE REQUEST POPUP ─────────────────────────────────────────────────

  let _popupTimer = null;
  let _popupCountdownInterval = null;
  const POPUP_DURATION = 10; // seconds

  function _showRequestPopup(requestId, senderUsername, senderId) {
    if (!DOM.requestPopup) return;
    _hideRequestPopup(); // clear any existing

    DOM.requestPopup.dataset.requestId = requestId;
    if (DOM.popupUsername) DOM.popupUsername.textContent = senderUsername;

    let remaining = POPUP_DURATION;
    const circumference = 2 * Math.PI * 20; // r=20
    if (DOM.popupRing) {
      DOM.popupRing.style.strokeDasharray = circumference;
      DOM.popupRing.style.strokeDashoffset = '0';
    }
    if (DOM.popupCountdown) DOM.popupCountdown.textContent = remaining;

    DOM.requestPopup.classList.add('show');

    _popupCountdownInterval = setInterval(() => {
      remaining--;
      if (DOM.popupCountdown) DOM.popupCountdown.textContent = remaining;
      if (DOM.popupRing) {
        const offset = circumference * (1 - remaining / POPUP_DURATION);
        DOM.popupRing.style.strokeDashoffset = offset;
      }
      if (remaining <= 0) {
        clearInterval(_popupCountdownInterval);
        _socket?.emit('timeout_vhomie_request', { requestId });
        _hideRequestPopup();
      }
    }, 1000);

    _popupTimer = setTimeout(() => {
      _hideRequestPopup();
    }, (POPUP_DURATION + 0.5) * 1000);
  }

  // Helper to force request popup hide when opening modal
  function _hideRequestPopup() {
    clearTimeout(_popupTimer);
    clearInterval(_popupCountdownInterval);
    DOM.requestPopup?.classList.remove('show');
    if (DOM.requestPopup) delete DOM.requestPopup.dataset.requestId;
  }

  // ─── CHAT TOPBAR REQUEST BUTTON ───────────────────────────────────────────

  function sendVhomieRequest() {
    if (!_currentPartnerUserId) {
      _showToast('No active chat partner.', 'error');
      return;
    }
    if (!_userId) {
      _showToast('Please refresh and try again.', 'error');
      return;
    }
    _setRequestBtnState('sending');
    _socket?.emit('send_vhomie_request', { receiverUserId: _currentPartnerUserId });
  }

  function _setRequestBtnState(state) {
    if (!DOM.requestBtn) return;
    DOM.requestBtn.disabled = (state !== 'idle');
    DOM.requestBtn.dataset.state = state;
    
    const isMobile = window.innerWidth <= 768;
    
    switch (state) {
      case 'idle':
        DOM.requestBtn.innerHTML = isMobile ? '✨ V' : '✨ Add VHOMIE';
        DOM.requestBtn.title = 'Send VHOMIE request';
        break;
      case 'sending':
        DOM.requestBtn.innerHTML = isMobile ? '⏳ V' : '⏳ Sending...';
        break;
      case 'sent':
        DOM.requestBtn.innerHTML = isMobile ? '✓ V' : '✓ Sent!';
        DOM.requestBtn.title = 'Request sent — waiting for response';
        break;
      case 'vhomies':
        DOM.requestBtn.innerHTML = isMobile ? '💚 V' : '💚 VHOMIES';
        DOM.requestBtn.title = 'You are VHOMIES!';
        break;
    }
  }

  // ─── NOTIFICATION BADGE ───────────────────────────────────────────────────

  function _updateNotifBadge() {
    if (!DOM.notifBadge) return;
    if (_notifCount > 0) {
      DOM.notifBadge.textContent = _notifCount > 9 ? '9+' : _notifCount;
      DOM.notifBadge.style.display = 'flex';
    } else {
      DOM.notifBadge.style.display = 'none';
    }
  }

  // ─── TOAST NOTIFICATIONS ──────────────────────────────────────────────────

  function _showToast(text, type = 'info') {
    if (!DOM.toastContainer) return;
    const toast = document.createElement('div');
    toast.className = `vybe-toast vybe-toast-${type}`;
    toast.textContent = text;
    DOM.toastContainer.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add('show'));
    setTimeout(() => {
      toast.classList.remove('show');
      setTimeout(() => toast.remove(), 400);
    }, 3500);
  }

  // ─── UTILS ────────────────────────────────────────────────────────────────

  function generateUUID() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = Math.random() * 16 | 0;
      return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
    });
  }

  function escHtml(str) {
    return String(str || '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[m]);
  }

  // Helper to resolve avatar profile picture URL
  function getAvatarUrl(user) {
    if (!user) return "https://placehold.co/100?text=V&bg=111&clr=caff00";
    return user.profilePicture || user.avatar || "https://placehold.co/100?text=V&bg=111&clr=caff00";
  }

  function _moodEmoji(mood) {
    return { hype: '🔥', lowkey: '😶‍🌫️', deeptalk: '🧠', silly: '😂', '3amfeels': '🌙', boredaf: '🎮' }[mood] || '✨';
  }

  function _relativeTime(timestamp) {
    if (!timestamp) return 'Offline';
    const diff = Date.now() - timestamp;
    if (diff < 60000) return 'Just now';
    if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
    if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
    return `${Math.floor(diff / 86400000)}d ago`;
  }

  // ─── PUBLIC API ───────────────────────────────────────────────────────────

  return {
    init,
    openDrawer,
    closeDrawer,
    switchTab,
    sendVhomieRequest,
    getUserId: () => _userId,
    getUsername: () => _username,
    setPartnerUserId: (uid) => { _currentPartnerUserId = uid; _setRequestBtnState('idle'); },
    clearPartnerUserId: () => { _currentPartnerUserId = null; _setRequestBtnState('idle'); },
    showToast: _showToast
  };
})();
