// auth.js - Authenticatie, Database & Gemeente Opslag

const SUPABASE_URL = 'https://zisirffmoiezwfcidezc.supabase.co';
const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inppc2lyZmZtb2llendmY2lkZXpjIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjkxNzUwMDYsImV4cCI6MjA4NDc1MTAwNn0.rVcLHYlGREqGeaX0W7r7RX9y0X9NdnwY_RQsb1508OU';

const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
window.supabase = supabaseClient;

let currentUser = null;
let isLoginMode = true;

const loginScreen = document.getElementById('login-screen');
const appContainer = document.querySelector('.app-container');
const emailInput = document.getElementById('email');
const passwordInput = document.getElementById('password');
const actionBtn = document.getElementById('auth-action-btn');
const toggleBtn = document.getElementById('toggle-auth-btn');
const authTitle = document.getElementById('auth-title');
const toggleText = document.getElementById('auth-toggle-text');
const authError = document.getElementById('auth-error');
const logoutBtn = document.getElementById('logout-btn');

window.supabaseAuth = {
    isLoggedIn: () => !!currentUser,
    getCurrentUser: () => currentUser,

    async getProfile(userId = null) {
        if (!currentUser && !userId) return null;
        const targetId = userId || currentUser.id;

        const { data, error } = await supabaseClient
            .from('profiles')
            .select('id, display_name')
            .eq('id', targetId)
            .maybeSingle(); // FIX: maybeSingle voorkomt de 406 error als je nog geen profiel hebt!

        if (error) console.error("Fout bij ophalen profiel:", error);
        return data;
    },

    async updateProfile(displayName) {
        if (!currentUser) throw new Error("Niet ingelogd");
        const { error } = await supabaseClient
            .from('profiles')
            .upsert({
                id: currentUser.id,
                display_name: displayName,
                updated_at: new Date().toISOString()
            });

        if (error) {
            console.error("Fout bij bijwerken profiel:", error);
            throw error;
        }
    },

    async searchProfiles(searchTerm) {
        const { data, error } = await supabaseClient
            .from('profiles')
            .select('id, display_name')
            .ilike('display_name', `%${searchTerm}%`) // Zoekt op (delen van) de naam
            .limit(20);

        if (error) {
            console.error("Fout bij zoeken profielen:", error);
            return [];
        }
        return data || [];
    },
    // --- EINDE SOCIALE FUNCTIES ---

    // Gelijktijdige aanroepen (dashboard, hardlopen, fietsen...) delen één netwerkverzoek
    _listPromise: null,
    listActivities() {
        if (!currentUser) return Promise.resolve([]);
        if (!this._listPromise) {
            this._listPromise = this._listActivitiesRaw().finally(() => { this._listPromise = null; });
        }
        return this._listPromise;
    },

    async _listActivitiesRaw() {
        const { data, error } = await supabaseClient
            .from('activities')
            .select('id, user_id, file_name, summary, ride_date')
            .eq('user_id', currentUser.id)
            .order('ride_date', { ascending: false });

        if (error) throw error;
        return data.map(d => ({ ...d, fileName: d.file_name }));
    },

    async getActivityFile(id) {
        const { data, error } = await supabaseClient
            .from('activities')
            .select('file_data')
            .eq('id', id)
            .single();

        if (error) throw error;
        const fd = data.file_data;
        if (fd == null) { const err = new Error('Geen bestandsdata voor deze activiteit'); err.code = 'NO_FILE_DATA'; throw err; }
        let part;
        if (typeof fd === 'string') {
            // bytea komt als hex-string ("\\x3c3f...") terug, tekstkolom als gewone tekst
            if (/^\\x[0-9a-fA-F]*$/.test(fd)) {
                const hex = fd.slice(2);
                const bytes = new Uint8Array(hex.length / 2);
                for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
                part = bytes;
            } else {
                part = fd;
            }
        } else if (Array.isArray(fd)) {
            part = new Uint8Array(fd);
        } else if (fd && Array.isArray(fd.data)) {
            part = new Uint8Array(fd.data);
        } else {
            part = String(fd);
        }
        return new Blob([part], { type: 'application/xml' });
    },

    async saveActivity({ fileBlob, fileName, summary }) {
        if (!currentUser) throw new Error("Niet ingelogd");

        // We sturen de tekst van de GPX, dat is veel compacter dan een array van getallen
        const fileText = await fileBlob.text();

        const { data, error } = await supabaseClient
            .from('activities')
            .insert({
                user_id: currentUser.id,
                file_name: fileName,
                file_data: fileText, // Sla op als tekst, dit voorkomt de enorme array-overhead
                summary: summary,
                ride_date: summary.rideDate || new Date().toISOString()
            })
            .select();

        if (error) {
            // Als tekst opslaan faalt (bijv. door kolomtype), probeer dan zonder file_data
            // zodat de rit in ieder geval in de lijst komt te staan.
            console.error("Opslaan met data mislukt, probeer alleen summary...", error);
            const { data: data2, error: error2 } = await supabaseClient
                .from('activities')
                .insert({
                    user_id: currentUser.id,
                    file_name: fileName,
                    summary: summary,
                    ride_date: summary.rideDate || new Date().toISOString()
                })
                .select();

            if (error2) throw error2;
            if (window.showToast) window.showToast('Let op: het GPX-bestand kon niet worden opgeslagen, alleen de samenvatting. Zie console.', 'error', 8000);
            return data2;
        }
        return data;
    },

    async updateActivitySummary(id, newSummary) {
        if (!currentUser) throw new Error("Niet ingelogd");

        // We sturen de update en vragen DIRECT de data terug (.select())
        const { data, error } = await supabaseClient
            .from('activities')
            .update({ summary: newSummary })
            .eq('id', id)
            .select();

        if (error) {
            console.error("Supabase Error bij update:", error);
            throw error;
        }
        // RLS blokkeert een update stil (0 rijen, geen fout): dat melden we nu wel
        if (!data || data.length === 0) {
            throw new Error('Database heeft niets bijgewerkt (controleer de UPDATE-policy op "activities")');
        }
        return data;
    },

    async deleteActivities(idsArray) {
        if (!currentUser) throw new Error("Niet ingelogd");
        const { error } = await supabaseClient
            .from('activities')
            .delete()
            .in('id', idsArray);
        if (error) throw error;
    },

    async saveConqueredMunicipalities(namesArray) {
        if (!currentUser || !namesArray || namesArray.length === 0) return;
        const records = namesArray.map(name => ({
            user_id: currentUser.id,
            municipality_name: name
        }));
        const { error } = await supabaseClient
            .from('user_municipalities')
            .upsert(records, { onConflict: 'user_id,municipality_name', ignoreDuplicates: true });
        if (error) console.error("Fout bij opslaan gemeentes:", error);
    },

    async getConqueredMunicipalities() {
        if (!currentUser) return [];
        const { data, error } = await supabaseClient
            .from('user_municipalities')
            .select('municipality_name');

        if (error) { console.error(error); return []; }
        return data.map(row => row.municipality_name);
    }
};

async function checkSession() {
    const { data: { session } } = await supabaseClient.auth.getSession();
    if (session) handleLoginSuccess(session.user);
    else loginScreen.style.display = 'flex';
}

function toggleAuthMode(e) {
    if(e) e.preventDefault();
    isLoginMode = !isLoginMode;
    if(authError) authError.style.display = 'none';

    if (isLoginMode) {
        authTitle.innerText = "Log in om verder te gaan";
        actionBtn.innerText = "Inloggen";
        toggleText.innerText = "Nog geen account?";
        toggleBtn.innerText = "Maak account";
        actionBtn.style.background = "#fc4c02"; 
    } else {
        authTitle.innerText = "Maak een nieuw account";
        actionBtn.innerText = "Registreren";
        toggleText.innerText = "Heb je al een account?";
        toggleBtn.innerText = "Log hier in";
        actionBtn.style.background = "#28a745"; 
    }
}

async function handleAuthAction() {
    const email = emailInput.value.trim();
    const password = passwordInput.value.trim();
    if(!email || !password) { showError("Vul alle velden in."); return; }
    if(authError) authError.style.display = 'none';
    actionBtn.innerText = "Laden..."; actionBtn.disabled = true;

    try {
        if (isLoginMode) {
            const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password });
            if (error) throw error;
            handleLoginSuccess(data.user);
        } else {
            const { data, error } = await supabaseClient.auth.signUp({ email, password });
            if (error) throw error;
            if(data.session) handleLoginSuccess(data.session.user);
            else { alert("Registratie gelukt! Je kunt nu inloggen."); toggleAuthMode(); }
        }
    } catch (error) {
        console.error(error); showError(error.message);
    } finally {
        actionBtn.innerText = isLoginMode ? "Inloggen" : "Registreren";
        actionBtn.disabled = false;
    }
}

function showError(msg) {
    if(msg.includes("Invalid login")) msg = "Ongeldig email of wachtwoord.";
    if(authError) {
        authError.innerText = msg; 
        authError.style.display = 'block';
    } else {
        alert(msg);
    }
}

function handleLoginSuccess(user) {
    currentUser = user;
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!reduceMotion && getComputedStyle(loginScreen).display !== 'none') {
        // Login vervaagt zacht weg terwijl de app er al doorheen komt
        loginScreen.classList.add('leaving');
        setTimeout(() => { loginScreen.style.display = 'none'; loginScreen.classList.remove('leaving'); }, 540);
    } else {
        loginScreen.style.display = 'none';
    }
    appContainer.classList.remove('hidden');
    if(window.updateDashboard) window.updateDashboard();
    if(window.switchTab) window.switchTab('dashboard');
}

if(actionBtn) actionBtn.addEventListener('click', handleAuthAction);
if(toggleBtn) toggleBtn.addEventListener('click', toggleAuthMode);
if(logoutBtn) logoutBtn.addEventListener('click', async () => { await supabaseClient.auth.signOut(); window.location.reload(); });
document.addEventListener('DOMContentLoaded', checkSession);