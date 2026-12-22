export function initCalls({
  supabase,
  getCurrentProfile,
  getActiveRoom,
  getRoomUnlockedUntil,
  getPowerRoomExpiresAt,
  showToast
}) {
  const bridge = window.Capacitor;
  const nativeCalls = bridge?.Plugins?.NexusCallNotifications;
  const isAndroid = Boolean(nativeCalls);
  const targetDialog = document.querySelector("#callTargetDialog");
  const callDialog = document.querySelector("#callDialog");
  const restoreCallButton = document.querySelector("#restoreCallButton");
  const targetList = document.querySelector("#callTargetList");
  const callStatus = document.querySelector("#callStatus");
  const callPeerName = document.querySelector("#callPeerName");
  const callAvatar = document.querySelector("#callAvatar");
  const remoteVideo = document.querySelector("#callRemoteVideo");
  const localVideo = document.querySelector("#callLocalVideo");
  const remoteAudio = document.querySelector("#callRemoteAudio");
  let inboxChannel;
  let currentCall;
  let targetCallType = "audio";
  let targetScope = "room";
  let skipNextDialogClose = false;
  let deviceToken;
  let registeredUserId;
  let fullScreenEnabled;
  let expiryTimer;
  let accessExpiryTimer;
  let callHeartbeatTimer;
  let pendingActionPromise = Promise.resolve();

  const button = (selector) => document.querySelector(selector);
  const PeerConnection = window.RTCPeerConnection || window.webkitRTCPeerConnection;
  const MediaStreamConstructor = window.MediaStream || window.webkitMediaStream;
  const IceCandidateConstructor = window.RTCIceCandidate || window.webkitRTCIceCandidate;
  const SessionDescriptionConstructor =
    window.RTCSessionDescription || window.webkitRTCSessionDescription;

  function getUserMedia(constraints) {
    const modernGetUserMedia = navigator.mediaDevices?.getUserMedia;
    if (typeof modernGetUserMedia === "function") {
      return modernGetUserMedia.call(navigator.mediaDevices, constraints);
    }

    const legacyGetUserMedia =
      navigator.getUserMedia || navigator.webkitGetUserMedia || navigator.mozGetUserMedia;
    if (typeof legacyGetUserMedia !== "function") {
      return Promise.reject(new Error("This Android WebView does not support microphone or camera access."));
    }
    return new Promise((resolve, reject) => {
      legacyGetUserMedia.call(navigator, constraints, resolve, reject);
    });
  }

  function runRtcMethod(target, methodName, args = []) {
    const method = target?.[methodName];
    if (typeof method !== "function") {
      return Promise.reject(new Error(`This Android WebView does not support ${methodName}.`));
    }

    if (method.length <= args.length) {
      try {
        return Promise.resolve(method.apply(target, args));
      } catch (error) {
        return Promise.reject(error);
      }
    }

    return new Promise((resolve, reject) => {
      let completed = false;
      const succeed = (value) => {
        if (completed) return;
        completed = true;
        resolve(value);
      };
      const fail = (error) => {
        if (completed) return;
        completed = true;
        reject(error instanceof Error ? error : new Error(String(error)));
      };

      try {
        method.apply(target, [...args, succeed, fail]);
      } catch (error) {
        fail(error);
      }
    });
  }

  function toSessionDescription(description) {
    return !window.RTCPeerConnection && SessionDescriptionConstructor
      ? new SessionDescriptionConstructor(description)
      : description;
  }

  function serializeSessionDescription(description) {
    return typeof description.toJSON === "function"
      ? description.toJSON()
      : { type: description.type, sdp: description.sdp };
  }

  function serializeIceCandidate(candidate) {
    return typeof candidate.toJSON === "function"
      ? candidate.toJSON()
      : {
          candidate: candidate.candidate,
          sdpMid: candidate.sdpMid,
          sdpMLineIndex: candidate.sdpMLineIndex
        };
  }

  async function invoke(action, values = {}) {
    const { data, error } = await supabase.functions.invoke("manage-calls", {
      body: { action, ...values }
    });
    if (error) {
      if (typeof data?.error === "string") throw new Error(data.error);
      if (error.context instanceof Response) {
        let body;
        try {
          body = await error.context.clone().json();
        } catch (parseError) {
          console.info("Could not read the call-service error response.", parseError);
        }
        if (typeof body?.error === "string") throw new Error(body.error);
      }
      throw new Error(error.message || "Call service is unavailable.");
    }
    if (data?.error) throw new Error(data.error);
    return data;
  }

  function showCallStatus(text) {
    callStatus.textContent = text;
  }

  function setCallButtons(mode, callType) {
    button("#callAcceptButton").hidden = mode !== "incoming";
    button("#callDeclineButton").hidden = mode !== "incoming";
    button("#callCancelButton").hidden = mode !== "outgoing";
    button("#callMuteButton").hidden = mode !== "active";
    button("#callEndButton").hidden = mode !== "active" && mode !== "connecting";
    button("#callCameraButton").hidden = mode !== "active" || callType !== "video";
    button("#callFlipCameraButton").hidden = mode !== "active" || callType !== "video";
    button("#callSpeakerButton").hidden = mode !== "active";
    button("#callSpeakerButton").textContent = currentCall?.speakerphone ? "SPEAKER ON" : "EARPIECE";
    button("#callFlipCameraButton").textContent =
      currentCall?.cameraFacing === "environment" ? "SWITCH TO FRONT" : "SWITCH TO BACK";
    button("#callModeLabel").textContent = mode === "incoming"
      ? "INCOMING · PRIVATE CALL"
      : mode === "outgoing"
        ? "OUTGOING · PRIVATE CALL"
        : "NEXUS-09 · PRIVATE CALL";
  }

  function showCallDialog() {
    if (!callDialog.open) callDialog.showModal();
    restoreCallButton.hidden = true;
  }

  function minimizeCallDialog() {
    if (!currentCall || !callDialog.open) return;
    skipNextDialogClose = true;
    callDialog.close();
    restoreCallButton.hidden = false;
  }

  function openCallWindow(mode, session) {
    callPeerName.textContent = session.peerName;
    callAvatar.textContent = session.peerName.trim().charAt(0).toUpperCase() || "N";
    remoteVideo.hidden = session.call.call_type !== "video";
    localVideo.hidden = session.call.call_type !== "video";
    remoteVideo.srcObject = null;
    localVideo.srcObject = null;
    remoteAudio.srcObject = null;
    setCallButtons(mode, session.call.call_type);
    showCallStatus(mode === "incoming"
      ? `${session.call.call_type === "video" ? "Video" : "Voice"} call · ${session.scopeName}`
      : mode === "outgoing"
        ? `Calling · ${session.scopeName}`
        : "Connecting securely…");
    showCallDialog();
  }

  function scopeName(scope) {
    return scope === "power" ? "Power Room" : scope === "member" ? "NEXUS-09 member" : "Private room";
  }

  function roomCallIsActive() {
    return Boolean(getActiveRoom()?.id) && getRoomUnlockedUntil() > Date.now();
  }

  function powerCallIsActive() {
    return getPowerRoomExpiresAt() > Date.now();
  }

  function refreshControls() {
    button("#callsNav").hidden = !isAndroid;
    button("#roomCallControls").hidden = !isAndroid || !roomCallIsActive();
    const powerControls = document.querySelector(".power-call-controls");
    powerControls.hidden = !isAndroid || !powerCallIsActive();
    const callAlertsButton = button("#enableCallAlertsButton");
    callAlertsButton.hidden = !isAndroid || (Boolean(deviceToken) && fullScreenEnabled !== false);
    callAlertsButton.textContent = deviceToken && fullScreenEnabled === false
      ? "ALLOW LOCK-SCREEN CALLS"
      : "ENABLE CALL ALERTS";
  }

  async function registerToken(token) {
    const userId = getCurrentProfile()?.id;
    if (!token || !userId || (token === deviceToken && userId === registeredUserId)) return;
    await invoke("register_device", { deviceToken: token });
    deviceToken = token;
    registeredUserId = userId;
    refreshControls();
  }

  async function enableCallAlerts() {
    try {
      const result = await nativeCalls.requestCallAlerts();
      fullScreenEnabled = result?.fullScreenEnabled === true;
      refreshControls();
      await registerToken(result?.token);
      if (!fullScreenEnabled) {
        await nativeCalls.openFullScreenSettings();
        showToast("Allow full-screen notifications for NEXUS-09 to show calls over the lock screen.");
      } else {
        showToast("Incoming call alerts are enabled on this device.");
      }
    } catch (error) {
      console.error("Could not enable NEXUS-09 call alerts.", error);
      showToast(error.message || "Call alerts could not be enabled.");
    }
  }

  async function refreshDeviceToken() {
    if (!isAndroid || !getCurrentProfile()) return;
    try {
      const result = await nativeCalls.getDeviceToken();
      fullScreenEnabled = result?.fullScreenEnabled === true;
      refreshControls();
      await registerToken(result?.token);
    } catch (error) {
      console.info("Incoming call alerts are not enabled on this device.", error.message);
      refreshControls();
    }
  }

  function makeCallStatusMessage(text) {
    const message = document.createElement("p");
    message.className = "feature-empty";
    message.textContent = text;
    return message;
  }

  async function openTargetPicker(scope, callType) {
    if (!isAndroid) {
      showToast("One-to-one calls are available in the Android app.");
      return;
    }
    if (currentCall || callDialog.open) {
      showToast("Finish your current call before starting another.");
      return;
    }
    const room = getActiveRoom();
    const roomId = scope === "room" && roomCallIsActive() ? room.id : null;
    if ((scope === "room" && !roomId) || (scope === "power" && !powerCallIsActive())) {
      showToast(scope === "power"
        ? "Unlock the Power Room before calling its members."
        : "Unlock a room before calling its members.");
      return;
    }
    targetScope = scope;
    targetCallType = callType;
    button("#callTargetTitle").textContent =
      `Choose someone for a ${callType === "video" ? "video" : "voice"} call.`;
    button("#callTargetCopy").textContent =
      `Only members with active access to ${scopeName(scope)} are listed.`;
    targetList.replaceChildren(makeCallStatusMessage("Loading members with active room access…"));
    if (!targetDialog.open) targetDialog.showModal();

    try {
      const { peers } = await invoke("list_peers", { scope, roomId });
      if (!peers.length) {
        targetList.replaceChildren(makeCallStatusMessage("No other members currently have access to this room."));
        return;
      }
      targetList.replaceChildren(...peers.map((peer) => {
        const peerButton = document.createElement("button");
        peerButton.type = "button";
        peerButton.className = "call-target-button";
        const avatar = document.createElement("span");
        avatar.className = "call-target-avatar";
        avatar.textContent = peer.display_name.trim().charAt(0).toUpperCase() || "N";
        const copy = document.createElement("span");
        copy.className = "call-target-copy";
        const name = document.createElement("strong");
        name.textContent = peer.display_name;
        const detail = document.createElement("small");
        detail.textContent = `${peer.handle.toUpperCase()} · ${peer.role.replace("_", " ").toUpperCase()}`;
        copy.append(name, detail);
        peerButton.append(avatar, copy);
        peerButton.addEventListener("click", () => {
          targetDialog.close();
          void startCall(peer, scope, roomId, callType);
        });
        return peerButton;
      }));
    } catch (error) {
      console.error("Could not load eligible NEXUS-09 call recipients.", error);
      targetList.replaceChildren(makeCallStatusMessage(error.message || "Room members could not be loaded."));
    }
  }

  function stopVibration() {
    if (typeof navigator.vibrate === "function") navigator.vibrate(0);
    if (nativeCalls) {
      void nativeCalls.stopIncomingAlert().catch((error) => {
        console.error("Could not stop the NEXUS-09 incoming-call alert.", error);
      });
    }
  }

  function makeSession(call, peerName, isCaller) {
    return {
      call,
      peerName,
      isCaller,
      scopeName: scopeName(call.scope),
      channel: null,
      peerConnection: null,
      localStream: null,
      remoteStream: null,
      remoteCandidates: [],
      pendingLocalCandidates: [],
      processedSignals: new Set(),
      signalQueue: Promise.resolve(),
      outgoingSignalQueue: Promise.resolve(),
      localDescriptionSent: false,
      answered: false,
      closing: false,
      muted: false,
      cameraEnabled: true,
      heartbeatFailures: 0
    };
  }

  function scheduleCallTimers(session) {
    window.clearTimeout(expiryTimer);
    window.clearTimeout(accessExpiryTimer);
    if (session.call.status === "ringing") {
      expiryTimer = window.setTimeout(() => {
        if (currentCall !== session || session.closing) return;
        showCallStatus("This call expired.");
        void closeCurrentCall(session.isCaller ? "cancel" : "decline", true);
      }, Math.max(0, Date.parse(session.call.expires_at) - Date.now()));
    }
    const accessExpiry = Date.parse(session.call.access_expires_at);
    if (Number.isFinite(accessExpiry)) {
      accessExpiryTimer = window.setTimeout(() => {
        if (currentCall !== session || session.closing) return;
        showCallStatus("Room access expired. The call has ended.");
        void closeCurrentCall("end", true);
      }, Math.max(0, accessExpiry - Date.now()));
    }
  }

  function startCallHeartbeat(session) {
    if (session.call.scope !== "member" || callHeartbeatTimer) return;
    const heartbeat = () => {
      if (currentCall !== session || session.closing) return;
      void invoke("heartbeat", { callId: session.call.id }).then(() => {
        session.heartbeatFailures = 0;
      }).catch((error) => {
        console.error("Could not maintain the NEXUS-09 member call.", error);
        session.heartbeatFailures += 1;
        if (session.heartbeatFailures >= 3) {
          showCallStatus("Call connection was lost.");
          void closeCurrentCall("end", true);
          return;
        }
        showCallStatus("Call connection interrupted. Trying to reconnect…");
      });
    };
    heartbeat();
    callHeartbeatTimer = window.setInterval(heartbeat, 30_000);
  }

  async function requestMediaPermission(callType) {
    await nativeCalls.requestMediaPermissions({ callType });
  }

  async function startCall(peer, scope, roomId, callType) {
    try {
      if (!getCurrentProfile()) throw new Error("Sign in before placing a call.");
      await requestMediaPermission(callType);
      const { call, pushSent } = await invoke("create", {
        scope,
        roomId,
        calleeId: peer.id,
        callType
      });
      currentCall = makeSession(call, peer.display_name, true);
      scheduleCallTimers(currentCall);
      openCallWindow("outgoing", currentCall);
      if (!pushSent) {
        showCallStatus("Ringing · recipient may need to open the app");
      }
      await connectCall(currentCall);
      await sendOffer(currentCall);
    } catch (error) {
      console.error("Could not start the NEXUS-09 call.", error);
      const message = error instanceof Error ? error.message : "The call could not be started.";
      if (currentCall) {
        const action = currentCall.call.status === "ringing" ? "cancel" : "end";
        await closeCurrentCall(action, true, 8000);
        showCallStatus(`Call setup failed: ${message}`);
      } else {
        showToast(message);
      }
    }
  }

  async function setNativeCallAudio(active, speakerphone = false) {
    if (!nativeCalls?.setCallAudioRoute) return;
    try {
      await nativeCalls.setCallAudioRoute({ active, speakerphone });
    } catch (error) {
      console.error("Could not update NEXUS-09 call audio routing.", error);
    }
  }

  async function setNativeCallInProgress(active) {
    if (!nativeCalls?.setCallInProgress) return;
    try {
      await nativeCalls.setCallInProgress({ active });
    } catch (error) {
      console.error("Could not update the Android call picture-in-picture state.", error);
    }
  }

  async function callMember(profile, callType) {
    if (!isAndroid) {
      showToast("Member-to-member calls are available in the Android app.");
      return;
    }
    if (!profile?.id || profile.id === getCurrentProfile()?.id) return;
    if (currentCall || callDialog.open) {
      showToast("Finish your current call before starting another.");
      return;
    }
    await startCall(
      { id: profile.id, display_name: profile.display_name || "NEXUS-09 member" },
      "member",
      null,
      callType
    );
  }

  async function acceptIncomingCall(session) {
    if (currentCall !== session || session.closing) return;
    button("#callAcceptButton").disabled = true;
    try {
      await requestMediaPermission(session.call.call_type);
      showCallStatus("Preparing microphone and camera…");
      await acquireLocalMedia(session);
      await invoke("accept", { callId: session.call.id });
      session.call.status = "active";
      startCallHeartbeat(session);
      window.clearTimeout(expiryTimer);
      stopVibration();
      setCallButtons("connecting", session.call.call_type);
      showCallStatus("Connecting securely…");
      await connectCall(session);
    } catch (error) {
      console.error("Could not answer the NEXUS-09 call.", error);
      if (session.call.status === "active") {
        await closeCurrentCall("end", true);
        showToast(error.message || "The call could not be answered.");
        return;
      }
      showCallStatus(error.message || "The call could not be answered.");
      button("#callAcceptButton").disabled = false;
    }
  }

  async function loadPeerName(userId) {
    const { data, error } = await supabase
      .from("profiles")
      .select("display_name")
      .eq("id", userId)
      .maybeSingle();
    if (error) throw error;
    return data?.display_name || "NEXUS-09 member";
  }

  async function receiveIncomingCall(call) {
    if (!isAndroid || call.status !== "ringing" || call.callee_id !== getCurrentProfile()?.id) return;
    try {
      await nativeCalls.markIncomingCallHandled({ callId: call.id });
    } catch (error) {
      console.error("Could not dismiss the duplicate NEXUS-09 call notification.", error);
    }
    if (currentCall) {
      try {
        await invoke("decline", { callId: call.id });
      } catch (error) {
        console.error("Could not decline a second incoming call.", error);
      }
      showToast("You are already handling another call.");
      return;
    }
    try {
      const peerName = await loadPeerName(call.caller_id);
      if (Date.parse(call.expires_at) <= Date.now()) return;
      const session = makeSession(call, peerName, false);
      currentCall = session;
      scheduleCallTimers(session);
      openCallWindow("incoming", session);
      if (nativeCalls) {
        await nativeCalls.startIncomingAlert();
      } else if (typeof navigator.vibrate === "function") {
        navigator.vibrate([0, 900, 500, 900, 500, 1300]);
      }
    } catch (error) {
      console.error("Could not open an incoming NEXUS-09 call.", error);
      showToast(error.message || "The incoming call could not be opened.");
    }
  }

  async function handleCallUpdate(call) {
    if (!currentCall || currentCall.call.id !== call.id) return;
    if (call.status === "active") {
      currentCall.call.status = "active";
      startCallHeartbeat(currentCall);
      window.clearTimeout(expiryTimer);
      setCallButtons(currentCall.peerConnection ? "active" : "connecting", call.call_type);
      showCallStatus(currentCall.peerConnection?.remoteDescription
        ? "Answer received · connecting peer-to-peer…"
        : "Call accepted · waiting for peer answer…");
      return;
    }
    if (["rejected", "cancelled", "ended", "expired"].includes(call.status)) {
      currentCall.call.status = call.status;
      const message = call.status === "rejected"
        ? "Call declined."
        : call.status === "cancelled"
          ? "Call cancelled."
          : call.status === "expired"
            ? "This call expired."
            : "Call ended.";
      showCallStatus(message);
      await closeCurrentCall(null, false, 1200);
    }
  }

  async function subscribeInbox() {
    if (inboxChannel || !isAndroid || !getCurrentProfile()) return;
    const userId = getCurrentProfile().id;
    inboxChannel = supabase
      .channel("nexus09-call-inbox", { config: { private: true } })
      .on("postgres_changes", {
        event: "INSERT",
        schema: "public",
        table: "calls",
        filter: `callee_id=eq.${userId}`
      }, (event) => {
        void receiveIncomingCall(event.new);
      })
      .on("postgres_changes", {
        event: "UPDATE",
        schema: "public",
        table: "calls",
        filter: `callee_id=eq.${userId}`
      }, (event) => {
        void handleCallUpdate(event.new);
      })
      .subscribe((status) => {
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          console.error("NEXUS-09 call inbox channel failed.", status);
          showToast("Incoming call connection failed. Check your internet connection.");
        }
      });
  }

  function queueSignal(session, signal) {
    if (signal.sender_id === getCurrentProfile()?.id || session.processedSignals.has(signal.id)) {
      return session.signalQueue;
    }
    session.signalQueue = session.signalQueue.then(async () => {
      if (session.processedSignals.has(signal.id) || session.closing) return;
      session.processedSignals.add(signal.id);
      await processSignal(session, signal);
    }).catch((error) => {
      console.error("Could not process NEXUS-09 call signaling.", error);
      if (currentCall === session) {
        showCallStatus("Call connection failed. Try another network.");
        void closeCurrentCall("end", true);
      }
    });
    return session.signalQueue;
  }

  async function subscribeCall(session) {
    const callId = session.call.id;
    session.channel = supabase
      .channel(`nexus09-call-${callId}`, { config: { private: true } })
      .on("postgres_changes", {
        event: "INSERT",
        schema: "public",
        table: "call_signals",
        filter: `call_id=eq.${callId}`
      }, (event) => {
        void queueSignal(session, event.new);
      })
      .on("postgres_changes", {
        event: "UPDATE",
        schema: "public",
        table: "calls",
        filter: `id=eq.${callId}`
      }, (event) => {
        void handleCallUpdate(event.new);
      });

    await new Promise((resolve, reject) => {
      let completed = false;
      const timer = window.setTimeout(() => {
        if (completed) return;
        completed = true;
        reject(new Error("Secure call signaling timed out."));
      }, 12_000);
      session.channel.subscribe((status) => {
        if (status === "SUBSCRIBED" && !completed) {
          completed = true;
          window.clearTimeout(timer);
          resolve();
        } else if ((status === "CHANNEL_ERROR" || status === "TIMED_OUT") && !completed) {
          completed = true;
          window.clearTimeout(timer);
          reject(new Error("Secure call signaling could not connect."));
        }
      });
    });

    const { data, error } = await supabase
      .from("call_signals")
      .select("id,call_id,sender_id,signal_type,payload")
      .eq("call_id", callId)
      .order("id", { ascending: true })
      .limit(100);
    if (error) throw error;
    for (const signal of data || []) await queueSignal(session, signal);
    await session.signalQueue;
  }

  async function acquireLocalMedia(session) {
    if (typeof getUserMedia !== "function" || !PeerConnection) {
      throw new Error("This Android WebView does not support peer-to-peer calling.");
    }
    session.cameraFacing = session.cameraFacing || "user";
    if (typeof session.speakerphone !== "boolean") {
      session.speakerphone = session.call.call_type === "video";
    }
    if (session.localStream) return;
    const constraints = {
      audio: true,
      video: session.call.call_type === "video"
        ? {
            facingMode: { ideal: session.cameraFacing },
            width: { ideal: 320, max: 640 },
            height: { ideal: 240, max: 480 },
            frameRate: { ideal: 15, max: 20 }
          }
        : false
    };
    try {
      session.localStream = await getUserMedia(constraints);
    } catch (error) {
      if (session.call.call_type !== "video") throw error;
      console.info("Retrying video capture with basic constraints for an older Android WebView.", error);
      session.localStream = await getUserMedia({ audio: true, video: true });
    }
  }

  async function connectCall(session) {
    if (typeof getUserMedia !== "function" || !PeerConnection) {
      throw new Error("This Android WebView does not support peer-to-peer calling.");
    }
    await acquireLocalMedia(session);
    await setNativeCallAudio(true, session.speakerphone);
    await setNativeCallInProgress(true);
    if (session.call.call_type === "video") {
      localVideo.srcObject = session.localStream;
      localVideo.hidden = false;
    }

    session.remoteStream = MediaStreamConstructor ? new MediaStreamConstructor() : null;
    session.peerConnection = new PeerConnection({
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
      iceCandidatePoolSize: 4
    });
    if (typeof session.peerConnection.addTrack === "function") {
      for (const track of session.localStream.getTracks()) {
        session.peerConnection.addTrack(track, session.localStream);
      }
    } else if (typeof session.peerConnection.addStream === "function") {
      session.peerConnection.addStream(session.localStream);
    } else {
      throw new Error("This Android WebView cannot send call audio or video.");
    }
    const attachRemoteStream = (stream) => {
      if (!stream) return;
      session.remoteStream = stream;
      if (session.call.call_type === "video") {
        remoteVideo.srcObject = session.remoteStream;
        remoteVideo.hidden = false;
        remoteAudio.srcObject = null;
        void remoteVideo.play().catch((error) => {
          console.info("Remote call video is waiting for an interaction.", error);
        });
      } else {
        remoteAudio.srcObject = session.remoteStream;
        void remoteAudio.play().catch((error) => {
          console.info("Remote call audio is waiting for an interaction.", error);
        });
      }
    };
    if (typeof session.peerConnection.addTrack === "function") {
      session.peerConnection.ontrack = (event) => {
        const stream = event.streams?.[0];
        if (stream) {
          attachRemoteStream(stream);
        } else if (session.remoteStream && event.track) {
          session.remoteStream.addTrack(event.track);
          attachRemoteStream(session.remoteStream);
        }
      };
    } else {
      session.peerConnection.onaddstream = (event) => attachRemoteStream(event.stream);
    }
    session.peerConnection.onicecandidate = (event) => {
      if (!event.candidate || session.closing) return;
      const candidate = serializeIceCandidate(event.candidate);
      if (!session.localDescriptionSent) {
        session.pendingLocalCandidates.push(candidate);
      } else {
        void sendSignal(session, "ice", { candidate });
      }
    };
    session.peerConnection.onconnectionstatechange = () => {
      const state = session.peerConnection?.connectionState;
      if (state === "connected") {
        setCallButtons("active", session.call.call_type);
        showCallStatus("Connected · peer-to-peer");
      } else if (state === "disconnected") {
        showCallStatus("Connection interrupted. Reconnecting…");
      } else if (state === "failed") {
        void closeCurrentCall(
          "end",
          true,
          0,
          "Call accepted, but media could not connect. Try switching Wi-Fi/mobile data."
        );
      }
    };
    session.peerConnection.oniceconnectionstatechange = () => {
      const state = session.peerConnection?.iceConnectionState;
      if ((state === "connected" || state === "completed") && !session.closing) {
        setCallButtons("active", session.call.call_type);
        showCallStatus("Connected · peer-to-peer");
      } else if (state === "checking" && session.call.status === "active") {
        showCallStatus("Call accepted · checking audio/video path…");
      } else if (state === "failed") {
        const failureStatus =
          "No direct media route found. This network may require a TURN relay; try switching Wi-Fi/mobile data.";
        showCallStatus(failureStatus);
        void closeCurrentCall("end", true, 0, failureStatus);
      }
    };
    await subscribeCall(session);
  }

  async function sendSignal(session, signalType, payload) {
    if (session.closing) return;
    const next = session.outgoingSignalQueue.then(async () => {
      const { error } = await supabase.from("call_signals").insert({
        call_id: session.call.id,
        sender_id: getCurrentProfile()?.id,
        signal_type: signalType,
        payload
      });
      if (error) throw error;
    });
    session.outgoingSignalQueue = next.catch((error) => {
      console.error("Could not send NEXUS-09 call signaling.", error);
      if (currentCall === session) {
        showCallStatus("Call connection failed. Try another network.");
        void closeCurrentCall("end", true);
      }
    });
    await next;
  }

  async function flushLocalCandidates(session) {
    session.localDescriptionSent = true;
    const candidates = session.pendingLocalCandidates.splice(0);
    for (const candidate of candidates) {
      await sendSignal(session, "ice", { candidate });
    }
  }

  async function sendOffer(session) {
    const offer = await runRtcMethod(session.peerConnection, "createOffer");
    await runRtcMethod(session.peerConnection, "setLocalDescription", [
      toSessionDescription(offer)
    ]);
    await sendSignal(session, "offer", {
      description: serializeSessionDescription(session.peerConnection.localDescription)
    });
    await flushLocalCandidates(session);
    if (session.call.status === "ringing") showCallStatus(`Ringing · ${session.scopeName}`);
  }

  async function processSignal(session, signal) {
    if (session.closing || !session.peerConnection) return;
    if (signal.signal_type === "offer" && !session.isCaller) {
      if (!signal.payload?.description) throw new Error("The incoming call offer was incomplete.");
      showCallStatus("Offer received · preparing your answer…");
      await runRtcMethod(session.peerConnection, "setRemoteDescription", [
        toSessionDescription(signal.payload.description)
      ]);
      await flushRemoteCandidates(session);
      if (session.answered) return;
      session.answered = true;
      const answer = await runRtcMethod(session.peerConnection, "createAnswer");
      await runRtcMethod(session.peerConnection, "setLocalDescription", [
        toSessionDescription(answer)
      ]);
      await sendSignal(session, "answer", {
        description: serializeSessionDescription(session.peerConnection.localDescription)
      });
      await flushLocalCandidates(session);
      showCallStatus("Answer sent · connecting peer-to-peer…");
    } else if (signal.signal_type === "answer" && session.isCaller) {
      if (!signal.payload?.description || session.peerConnection.remoteDescription) return;
      await runRtcMethod(session.peerConnection, "setRemoteDescription", [
        toSessionDescription(signal.payload.description)
      ]);
      await flushRemoteCandidates(session);
    } else if (signal.signal_type === "ice") {
      if (!signal.payload?.candidate) return;
      const candidate = IceCandidateConstructor
        ? new IceCandidateConstructor(signal.payload.candidate)
        : signal.payload.candidate;
      if (session.peerConnection.remoteDescription) {
        await runRtcMethod(session.peerConnection, "addIceCandidate", [candidate]);
      } else {
        session.remoteCandidates.push(candidate);
      }
    }
  }

  async function flushRemoteCandidates(session) {
    const candidates = session.remoteCandidates.splice(0);
    for (const candidate of candidates) {
      await runRtcMethod(session.peerConnection, "addIceCandidate", [candidate]);
    }
  }

  async function acceptVisibleCall() {
    if (!currentCall || currentCall.isCaller) return;
    await acceptIncomingCall(currentCall);
  }

  async function closeCurrentCall(action, notifyServer, closeDelay = 0, finalStatus = "Call ended.") {
    const session = currentCall;
    if (!session || session.closing) return;
    session.closing = true;
    currentCall = null;
    window.clearTimeout(expiryTimer);
    window.clearTimeout(accessExpiryTimer);
    window.clearInterval(callHeartbeatTimer);
    callHeartbeatTimer = undefined;
    await setNativeCallInProgress(false);
    await setNativeCallAudio(false);
    stopVibration();
    if (notifyServer && action) {
      try {
        await invoke(action, { callId: session.call.id });
      } catch (error) {
        console.error("Could not update the NEXUS-09 call status.", error);
        showToast(error.message || "Call status could not be updated.");
      }
    }
    if (session.peerConnection) {
      session.peerConnection.ontrack = null;
      session.peerConnection.onaddstream = null;
      session.peerConnection.onicecandidate = null;
      session.peerConnection.onconnectionstatechange = null;
      session.peerConnection.oniceconnectionstatechange = null;
      session.peerConnection.close();
    }
    for (const track of session.localStream?.getTracks() || []) track.stop();
    for (const track of session.remoteStream?.getTracks() || []) track.stop();
    if (session.channel) {
      const status = await supabase.removeChannel(session.channel);
      if (status !== "ok") console.error("Could not close NEXUS-09 call signaling.", status);
    }
    remoteVideo.srcObject = null;
    localVideo.srcObject = null;
    remoteAudio.srcObject = null;
    restoreCallButton.hidden = true;
    button("#callAcceptButton").disabled = false;
    showCallStatus(finalStatus);
    if (callDialog.open) {
      window.setTimeout(() => {
        if (callDialog.open) {
          skipNextDialogClose = true;
          callDialog.close();
        }
      }, closeDelay);
    }
  }

  async function processNativeAction() {
    if (!isAndroid || !getCurrentProfile()) return;
    pendingActionPromise = pendingActionPromise.then(async () => {
      const pending = await nativeCalls.getPendingCallAction();
      if (!pending?.action || !pending.callId) return;
      if (pending.action !== "accept" && pending.action !== "decline") return;
      const { data: call, error } = await supabase
        .from("calls")
        .select("id,caller_id,callee_id,scope,room_id,call_type,status,expires_at,access_expires_at")
        .eq("id", pending.callId)
        .maybeSingle();
      if (error) throw error;
      if (!call || call.status !== "ringing" || call.callee_id !== getCurrentProfile()?.id) {
        showToast("This incoming call is no longer available.");
        return;
      }
      if (pending.action === "decline") {
        await invoke("decline", { callId: call.id });
        showToast("Call declined.");
        return;
      }
      const peerName = await loadPeerName(call.caller_id);
      const session = makeSession(call, peerName, false);
      currentCall = session;
      scheduleCallTimers(session);
      openCallWindow("incoming", session);
      await acceptIncomingCall(session);
    }).catch((error) => {
      console.error("Could not process an Android incoming call action.", error);
      showToast(error.message || "Incoming call could not be opened.");
    });
    await pendingActionPromise;
  }

  function onVisibilityChange() {
    if (document.visibilityState === "visible") {
      void refreshDeviceToken();
      void processNativeAction();
    }
  }

  button("#roomVoiceCallButton").addEventListener("click", () => void openTargetPicker("room", "audio"));
  button("#roomVideoCallButton").addEventListener("click", () => void openTargetPicker("room", "video"));
  button("#powerVoiceCallButton").addEventListener("click", () => void openTargetPicker("power", "audio"));
  button("#powerVideoCallButton").addEventListener("click", () => void openTargetPicker("power", "video"));
  button("#callsNav").addEventListener("click", () => {
    if (!isAndroid) return;
    const optionsDialog = button("#callOptionsDialog");
    if (!optionsDialog.open) optionsDialog.showModal();
  });
  button("#startVoiceCallButton").addEventListener("click", () => {
    button("#callOptionsDialog").close();
    void openTargetPicker("member", "audio");
  });
  button("#startVideoCallButton").addEventListener("click", () => {
    button("#callOptionsDialog").close();
    void openTargetPicker("member", "video");
  });
  button("#enableCallAlertsButton").addEventListener("click", () => void enableCallAlerts());
  button("#callAcceptButton").addEventListener("click", () => void acceptVisibleCall());
  button("#callDeclineButton").addEventListener("click", () => void closeCurrentCall("decline", true));
  button("#callCancelButton").addEventListener("click", () => void closeCurrentCall("cancel", true));
  button("#callEndButton").addEventListener("click", () => void closeCurrentCall("end", true));
  button("#callMinimizeButton").addEventListener("click", minimizeCallDialog);
  restoreCallButton.addEventListener("click", () => {
    if (currentCall) showCallDialog();
    else restoreCallButton.hidden = true;
  });
  button("#callMuteButton").addEventListener("click", () => {
    if (!currentCall?.localStream) return;
    currentCall.muted = !currentCall.muted;
    for (const track of currentCall.localStream.getAudioTracks()) track.enabled = !currentCall.muted;
    button("#callMuteButton").textContent = currentCall.muted ? "UNMUTE MIC" : "MUTE MIC";
  });
  button("#callCameraButton").addEventListener("click", () => {
    if (!currentCall?.localStream) return;
    currentCall.cameraEnabled = !currentCall.cameraEnabled;
    for (const track of currentCall.localStream.getVideoTracks()) track.enabled = currentCall.cameraEnabled;
    button("#callCameraButton").textContent = currentCall.cameraEnabled ? "CAMERA OFF" : "CAMERA ON";
  });
  button("#callSpeakerButton").addEventListener("click", () => {
    if (!currentCall?.localStream) return;
    currentCall.speakerphone = !currentCall.speakerphone;
    button("#callSpeakerButton").textContent = currentCall.speakerphone ? "SPEAKER ON" : "EARPIECE";
    void setNativeCallAudio(true, currentCall.speakerphone);
  });
  button("#callFlipCameraButton").addEventListener("click", async () => {
    const session = currentCall;
    if (!session?.localStream || !session.peerConnection) return;
    const oldTrack = session.localStream.getVideoTracks()[0];
    if (!oldTrack) return;
    const nextFacing = session.cameraFacing === "user" ? "environment" : "user";
    const previousFacing = session.cameraFacing;
    const sender = typeof session.peerConnection.getSenders === "function"
      ? session.peerConnection.getSenders().find((item) => item.track?.kind === "video")
      : null;
    try {
      if (sender?.replaceTrack) await sender.replaceTrack(null);
      oldTrack.stop();
      let nextStream;
      try {
        nextStream = await getUserMedia({
          video: { facingMode: { exact: nextFacing }, width: { ideal: 320 }, height: { ideal: 240 } },
          audio: false
        });
      } catch {
        try {
          nextStream = await getUserMedia({
            video: { facingMode: { ideal: nextFacing } },
            audio: false
          });
        } catch {
          nextStream = await getUserMedia({ video: true, audio: false });
        }
      }
      const nextTrack = nextStream.getVideoTracks()[0];
      if (!nextTrack) throw new Error("The selected camera is unavailable.");
      nextTrack.enabled = session.cameraEnabled;
      if (sender?.replaceTrack) await sender.replaceTrack(nextTrack);
      session.localStream.removeTrack(oldTrack);
      session.localStream.addTrack(nextTrack);
      session.cameraFacing = nextFacing;
      localVideo.srcObject = session.localStream;
      button("#callFlipCameraButton").textContent =
        nextFacing === "user" ? "SWITCH TO BACK" : "SWITCH TO FRONT";
      for (const track of nextStream.getTracks()) {
        if (track !== nextTrack) track.stop();
      }
    } catch (error) {
      console.error("Could not switch NEXUS-09 call cameras.", error);
      try {
        const recoveryStream = await getUserMedia({
          video: { facingMode: { ideal: previousFacing } },
          audio: false
        }).catch(() => getUserMedia({ video: true, audio: false }));
        const recoveryTrack = recoveryStream.getVideoTracks()[0];
        if (!recoveryTrack) throw new Error("The current camera could not be restored.");
        recoveryTrack.enabled = session.cameraEnabled;
        if (sender?.replaceTrack) await sender.replaceTrack(recoveryTrack);
        session.localStream.removeTrack(oldTrack);
        session.localStream.addTrack(recoveryTrack);
        localVideo.srcObject = session.localStream;
      } catch (recoveryError) {
        console.error("Could not restore the NEXUS-09 call camera.", recoveryError);
        void closeCurrentCall("end", true);
        showCallStatus("Camera switching failed and the call was ended.");
        return;
      }
      showCallStatus(error.message || "Camera could not be switched; the previous camera was restored.");
    }
  });
  callDialog.addEventListener("close", () => {
    stopVibration();
    if (skipNextDialogClose) {
      skipNextDialogClose = false;
      return;
    }
    if (currentCall) {
      const action = currentCall.isCaller
        ? (currentCall.call.status === "ringing" ? "cancel" : "end")
        : (currentCall.call.status === "ringing" ? "decline" : "end");
      void closeCurrentCall(action, true);
    }
  });
  callDialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    minimizeCallDialog();
  });
  document.addEventListener("visibilitychange", onVisibilityChange);

  return {
    async initialize() {
      refreshControls();
      await subscribeInbox();
      await refreshDeviceToken();
      await processNativeAction();
    },
    callMember,
    isAvailable: isAndroid,
    refreshControls,
    async dispose() {
      if (inboxChannel) {
        const status = await supabase.removeChannel(inboxChannel);
        if (status !== "ok") console.error("Could not close the NEXUS-09 call inbox.", status);
        inboxChannel = null;
      }
      if (currentCall) await closeCurrentCall("end", true);
      if (deviceToken && registeredUserId === getCurrentProfile()?.id) {
        try {
          await invoke("remove_device", { deviceToken });
        } catch (error) {
          console.error("Could not remove this device's NEXUS-09 call-alert token.", error);
          showToast(error.message || "Call alerts could not be disabled for this device.");
        }
      }
      deviceToken = undefined;
      registeredUserId = undefined;
      refreshControls();
      if (targetDialog.open) targetDialog.close();
      if (callDialog.open) {
        skipNextDialogClose = true;
        callDialog.close();
      }
    }
  };
}
