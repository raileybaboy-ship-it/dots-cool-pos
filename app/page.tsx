"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import html2canvas from "html2canvas-pro";

const GOOGLE_SCRIPT_URL =
  "https://script.google.com/macros/s/AKfycbyzSPl8MYTHUL7-d0Pi3JUdAchgwYENCzX9ws-jzTLkvqJxU6GSUxo9I8tFjYkM080nNg/exec";
const PWDCARE_VERIFY_URL =
  "https://pwd.doh.gov.ph/tbl_pwd_id_verificationlist.php";

const PENDING_QUEUE_KEY = "dots_pending_orders";
const CURRENT_USER_KEY = "dots_current_user";

function getPendingOrders(): any[] {
  try {
    return JSON.parse(localStorage.getItem(PENDING_QUEUE_KEY) || "[]");
  } catch {
    return [];
  }
}

function savePendingOrder(order: any) {
  const list = getPendingOrders();
  if (!list.some((o) => o.orderId === order.orderId)) {
    list.push(order);
    try {
      localStorage.setItem(PENDING_QUEUE_KEY, JSON.stringify(list));
    } catch {}
  }
}

function deletePendingOrder(orderId: string) {
  const list = getPendingOrders().filter((o) => o.orderId !== orderId);
  localStorage.setItem(PENDING_QUEUE_KEY, JSON.stringify(list));
}

function saveCache(key: string, data: any) {
  try {
    localStorage.setItem(key, JSON.stringify(data));
  } catch {}
}

function loadCache<T = any>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

async function checkOrderExists(orderId: string): Promise<boolean> {
  try {
    const res = await fetch(
      `${GOOGLE_SCRIPT_URL}?action=checkOrder&orderId=${encodeURIComponent(orderId)}`
    );
    if (!res.ok) return false;
    const data = await res.json();
    return Boolean(data.exists);
  } catch {
    return false;
  }
}

export default function AppWrapper() {
  const [user, setUser] = useState<{
    name: string;
    role: string;
    branch: string;
  } | null>(null);
  const [isOnline, setIsOnline] = useState(true);
  const [pendingCount, setPendingCount] = useState(0);
  const [isSyncing, setIsSyncing] = useState(false);
  const syncingRef = useRef(false);

  useEffect(() => {
    const savedUser = loadCache(CURRENT_USER_KEY);
    if (savedUser) setUser(savedUser);

    setIsOnline(navigator.onLine);
    setPendingCount(getPendingOrders().length);

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch((err) => {
        console.log("SW registration failed:", err);
      });
    }
  }, []);

  const handleLogin = (u: any) => {
    setUser(u);
    saveCache(CURRENT_USER_KEY, u);
  };

  const handleLogout = () => {
    setUser(null);
    localStorage.removeItem(CURRENT_USER_KEY);
  };

  const refreshPendingCount = useCallback(() => {
    setPendingCount(getPendingOrders().length);
  }, []);

  const syncPendingOrders = useCallback(async () => {
    if (!navigator.onLine || syncingRef.current) return;

    const pending = getPendingOrders();
    if (pending.length === 0) {
      setPendingCount(0);
      return;
    }

    syncingRef.current = true;
    setIsSyncing(true);

    try {
      pending.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

      for (const item of pending) {
        let sent = false;
        try {
          await fetch(GOOGLE_SCRIPT_URL, {
            method: "POST",
            mode: "no-cors",
            body: JSON.stringify(item.payload),
            headers: { "Content-Type": "text/plain" },
          });
          sent = true;
        } catch {
          sent = false;
        }

        if (!sent) break;

        let exists = false;
        for (let attempt = 0; attempt < 3; attempt++) {
          await new Promise((r) => setTimeout(r, 800));
          exists = await checkOrderExists(item.orderId);
          if (exists) break;
        }

        if (exists) {
          deletePendingOrder(item.orderId);
        } else {
          break;
        }
      }

      const remaining = getPendingOrders();
      setPendingCount(remaining.length);

      if (remaining.length === 0) {
        window.dispatchEvent(new Event("dots-synced"));
      }
    } finally {
      syncingRef.current = false;
      setIsSyncing(false);
    }
  }, []);

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      syncPendingOrders();
    };
    const handleOffline = () => {
      setIsOnline(false);
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    const timer = setInterval(() => {
      if (navigator.onLine) {
        refreshPendingCount();
        syncPendingOrders();
      }
    }, 8000);

    if (navigator.onLine) {
      setTimeout(() => syncPendingOrders(), 1200);
    }

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      clearInterval(timer);
    };
  }, [refreshPendingCount, syncPendingOrders]);

  if (!user) {
    return (
      <LoginScreen
        onLogin={handleLogin}
        isOnline={isOnline}
        pendingCount={pendingCount}
        isSyncing={isSyncing}
        onSyncNow={syncPendingOrders}
      />
    );
  }

  return (
    <DotsCoolPOS
      user={user}
      onLogout={handleLogout}
      isOnline={isOnline}
      pendingCount={pendingCount}
      isSyncing={isSyncing}
      onSyncNow={syncPendingOrders}
      refreshPendingCount={refreshPendingCount}
    />
  );
}

function LoginScreen({
  onLogin,
  isOnline,
  pendingCount,
  isSyncing,
  onSyncNow,
}: {
  onLogin: (user: any) => void;
  isOnline: boolean;
  pendingCount: number;
  isSyncing: boolean;
  onSyncNow: () => void;
}) {
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [users, setUsers] = useState<any[]>([]);

  useEffect(() => {
    const cached = loadCache<any[]>("dots_users");
    if (cached && cached.length > 0) setUsers(cached);

    if (navigator.onLine) {
      fetch(`${GOOGLE_SCRIPT_URL}?action=getUsers`)
        .then((res) => res.json())
        .then((data) => {
          if (!Array.isArray(data)) {
            setError("Invalid response from database.");
            return;
          }
          const rows = data.slice(1).filter((r: any) => r[0] && String(r[1]).trim() !== "");
          if (rows.length === 0) {
            setError("No cashiers found in the Users sheet. Add users in Google Sheets.");
            return;
          }
          setUsers(rows);
          saveCache("dots_users", rows);
          setError("");
        })
        .catch(() => {
          if (!cached || cached.length === 0) {
            setError("Cannot load users. Check script URL or add users in Google Sheets.");
          }
        });
    }
  }, []);

  const handleLogin = () => {
    const enteredPin = pin.trim();
    const foundUser = users.find((u) => String(u[1]).trim() === enteredPin);
    if (foundUser) {
      onLogin({
        name: String(foundUser[0]).trim(),
        role: String(foundUser[2]).trim(),
        branch: String(foundUser[3]).trim(),
      });
    } else {
      setError(users.length === 0 ? "No users loaded from Google Sheets." : "Invalid PIN");
      setPin("");
    }
  };

  return (
    <div className="min-h-[100dvh] flex items-center justify-center bg-[#F8F0FC] p-4">
      <div className="bg-white p-6 sm:p-8 rounded-3xl shadow-2xl w-full max-w-sm text-center">
        <div className="flex justify-center gap-2 mb-3">
          <span
            className={`px-2 py-1 rounded-full text-xs font-bold ${
              isOnline ? "bg-green-100 text-green-700" : "bg-orange-100 text-orange-700"
            }`}
          >
            {isOnline ? "🟢 Online" : "🟠 Offline"}
          </span>
          {pendingCount > 0 && (
            <button
              onClick={onSyncNow}
              className="px-2 py-1 rounded-full text-xs font-bold bg-yellow-200 text-yellow-900"
            >
              {isSyncing ? "🔄 Syncing..." : `⏳ ${pendingCount} pending`}
            </button>
          )}
        </div>

        <h1 className="text-3xl sm:text-4xl font-extrabold text-[#9B51E0] mb-2">
          Dots Cool
        </h1>
        <p className="text-gray-500 mb-6 sm:mb-8">Enter Cashier PIN</p>

        <div className="flex justify-center gap-2 mb-6 sm:mb-8">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className={`w-11 h-11 sm:w-12 sm:h-12 rounded-full border-2 flex items-center justify-center text-xl sm:text-2xl font-bold ${
                pin.length > i ? "border-[#FF66C4] text-[#FF66C4]" : "border-gray-200"
              }`}
            >
              {pin.length > i ? "•" : ""}
            </div>
          ))}
        </div>

        {error && <p className="text-red-500 mb-4 font-bold text-xs sm:text-sm">{error}</p>}

        <div className="grid grid-cols-3 gap-2">
          {[1, 2, 3, 4, 5, 6, 7, 8, 9, "C", 0, "⌫"].map((btn) => (
            <button
              key={btn}
              onClick={() => {
                if (btn === "C") setPin("");
                else if (btn === "⌫") setPin(pin.slice(0, -1));
                else if (pin.length < 4) setPin(pin + btn);
              }}
              className="bg-gray-100 text-gray-800 py-3 sm:py-4 rounded-xl text-xl font-bold active:bg-gray-300 touch-manipulation"
            >
              {btn}
            </button>
          ))}
        </div>

        <button
          onClick={handleLogin}
          disabled={pin.length < 4}
          className={`w-full mt-6 py-4 rounded-xl text-xl font-bold text-white touch-manipulation ${
            pin.length === 4 ? "bg-[#00B4D8]" : "bg-gray-300"
          }`}
        >
          Log In
        </button>
      </div>
    </div>
  );
}

function DotsCoolPOS({
  user,
  onLogout,
  isOnline,
  pendingCount,
  isSyncing,
  onSyncNow,
  refreshPendingCount,
}: {
  user: any;
  onLogout: () => void;
  isOnline: boolean;
  pendingCount: number;
  isSyncing: boolean;
  onSyncNow: () => void;
  refreshPendingCount: () => void;
}) {
  const [cart, setCart] = useState<any[]>([]);
  const [inventory, setInventory] = useState<any[]>([]);
  const [dbCombos, setDbCombos] = useState<any[]>([]);
  const [showMobileOrder, setShowMobileOrder] = useState(false);

  const [isFlavorModalOpen, setIsFlavorModalOpen] = useState(false);
  const [activeItem, setActiveItem] = useState<any>(null);
  const [selectedFlavors, setSelectedFlavors] = useState<string[]>([]);
  const [selectedAddOns, setSelectedAddOns] = useState<Record<string, number>>({});
  const [selectedSize, setSelectedSize] = useState<any>(null);

  const [isAdminModalOpen, setIsAdminModalOpen] = useState(false);
  const [newComboName, setNewComboName] = useState("");
  const [newComboFlavors, setNewComboFlavors] = useState<string[]>([]);
  const [newComboAddOns, setNewComboAddOns] = useState<string[]>([]);
  const [newComboColor, setNewComboColor] = useState("#9B51E0");
  const [isSavingCombo, setIsSavingCombo] = useState(false);

  // Senior / PWD + PWDCare (No ID Photo)
  const [isSeniorModalOpen, setIsSeniorModalOpen] = useState(false);
  const [seniorName, setSeniorName] = useState("");
  const [seniorId, setSeniorId] = useState("");
  const [pwdCareRef, setPwdCareRef] = useState("");
  const [isPwdVerified, setIsPwdVerified] = useState(false);
  const [isSenior, setIsSenior] = useState(false);

  const [paymentStage, setPaymentStage] = useState<
    "none" | "select" | "cash" | "gcash" | "receipt"
  >("none");
  const [cashTendered, setCashTendered] = useState("");
  const [lastOrder, setLastOrder] = useState<any>(null);
  const [isProcessing, setIsProcessing] = useState(false);

  const receiptRef = useRef<HTMLDivElement>(null);
  const downloadedOrderRef = useRef<string | null>(null);

  const fetchData = useCallback(() => {
    const cachedInv = loadCache<any[]>("dots_inventory");
    if (cachedInv) setInventory(cachedInv);

    const cachedCombos = loadCache<any[]>("dots_combos");
    if (cachedCombos) setDbCombos(cachedCombos);

    if (!navigator.onLine) return;

    fetch(`${GOOGLE_SCRIPT_URL}?action=getInventory`)
      .then((res) => res.json())
      .then((data) => {
        const rows = data.slice(1);
        setInventory(rows);
        saveCache("dots_inventory", rows);
      })
      .catch(() => {});

    fetch(`${GOOGLE_SCRIPT_URL}?action=getCombos`)
      .then((res) => res.json())
      .then((data) => {
        const parsed = data.slice(1).map((row: any) => ({
          id: Math.random().toString(),
          name: row[0],
          presetFlavors: row[1] ? row[1].split(",").map((s: string) => s.trim()) : [],
          presetAddOns: row[2] ? row[2].split(",").map((s: string) => s.trim()) : [],
          color: row[3] || "#9B51E0",
          isCombo: true,
        }));
        setDbCombos(parsed);
        saveCache("dots_combos", parsed);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    fetchData();
    const onSynced = () => fetchData();
    window.addEventListener("dots-synced", onSynced);
    return () => window.removeEventListener("dots-synced", onSynced);
  }, [fetchData]);

  const saveReceiptImage = async () => {
    if (!receiptRef.current || !lastOrder) return;
    try {
      const canvas = await html2canvas(receiptRef.current, {
        backgroundColor: "#ffffff",
        scale: 2,
      });
      const dataUrl = canvas.toDataURL("image/png");
      const link = document.createElement("a");
      link.download = `DotsCool_Receipt_${lastOrder.orderId}.png`;
      link.href = dataUrl;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (err) {
      console.error("Could not save receipt image", err);
    }
  };

  useEffect(() => {
    if (
      paymentStage === "receipt" &&
      lastOrder &&
      downloadedOrderRef.current !== lastOrder.orderId
    ) {
      downloadedOrderRef.current = lastOrder.orderId;
      const timer = setTimeout(() => saveReceiptImage(), 800);
      return () => clearTimeout(timer);
    }
  }, [paymentStage, lastOrder]);

  // CUP LIMITS: SOLO = 2 flavors, CLASSIC = 3 flavors, SUPREME = unlimited
  const BASE_SIZES = [
    { id: 1, name: "SOLO", price: 150, cc: 110, grams: 110, maxFlavors: 2, color: "#FF66C4" },
    { id: 2, name: "CLASSIC", price: 200, cc: 220, grams: 220, maxFlavors: 3, color: "#9B51E0" },
    { id: 3, name: "SUPREME", price: 250, cc: 260, grams: 260, maxFlavors: 999, color: "#00B4D8" },
  ];

  const MENU = [...BASE_SIZES, ...dbCombos];
  const FLAVORS = [
    "Mocha", "Ube", "Bubblegum", "Vanilla", "Mango", "Strawberry",
    "Pistachio", "Matcha", "Cookies 'n Creme", "Cotton Candy", "Chocolate", "Cheese",
  ];
  const ADD_ONS = [
    "Sprinkles", "Mini Mallows", "Pop Rocks", "Chocolate Syrup", "Strawberry Syrup",
  ];
  const ADD_ON_PRICE_PER_PC = 20;

  const checkStock = (itemName: string) => {
    const invItem = inventory.find(
      (i) => String(i[0]).trim().toLowerCase() === String(itemName).trim().toLowerCase()
    );
    if (!invItem) return 0;
    return Number(user.branch === "Branch 1" ? invItem[2] : invItem[3]) || 0;
  };

  const getFlavorStockGrams = (flavorName: string) => {
    const invItem = inventory.find(
      (i) => String(i[0]).trim().toLowerCase() === flavorName.trim().toLowerCase()
    );
    if (!invItem) return 0;
    return Number(user.branch === "Branch 1" ? invItem[2] : invItem[3]) || 0;
  };

  const getAddOnStockPcs = (addOnName: string) => {
    const invItem = inventory.find(
      (i) => String(i[0]).trim().toLowerCase() === addOnName.trim().toLowerCase()
    );
    if (!invItem) return 0;
    return Number(user.branch === "Branch 1" ? invItem[2] : invItem[3]) || 0;
  };

  const formatGrams = (g: number) => {
    if (g >= 1000) return `${(g / 1000).toFixed(2)} kg`;
    return `${Math.round(g)} g`;
  };

  const totalSelectedAddOnPcs = Object.values(selectedAddOns).reduce((a, b) => a + b, 0);
  const selectedAddOnCost = totalSelectedAddOnPcs * ADD_ON_PRICE_PER_PC;

  const formatAddOnsText = (addOnsObj: Record<string, number>) => {
    if (!addOnsObj) return "";
    return Object.entries(addOnsObj)
      .filter(([, qty]) => qty > 0)
      .map(([name, qty]) => (qty > 1 ? `${name} x${qty}` : name))
      .join(", ");
  };

  const deductLocalStock = (cartItems: any[]) => {
    setInventory((prev) => {
      const updated = prev.map((row) => [...row]);
      const stockColIdx = user.branch === "Branch 1" ? 2 : 3;

      cartItems.forEach((cartItem) => {
        // Deduct 1 cup from size row
        const cupIdx = updated.findIndex(
          (r) =>
            String(r[0]).trim().toLowerCase() ===
            String(cartItem.stockName).trim().toLowerCase()
        );
        if (cupIdx !== -1) {
          const current = Number(updated[cupIdx][stockColIdx]) || 0;
          updated[cupIdx][stockColIdx] = Math.max(0, current - 1);
        }

        // Deduct grams from each selected flavor
        const sizeObj = BASE_SIZES.find((s) => s.name === cartItem.stockName);
        const totalGrams = sizeObj?.grams || 110;
        const flavors: string[] = cartItem.flavors || [];
        if (flavors.length > 0) {
          const perFlavor = totalGrams / flavors.length;
          flavors.forEach((fl) => {
            const fIdx = updated.findIndex(
              (r) => String(r[0]).trim().toLowerCase() === fl.trim().toLowerCase()
            );
            if (fIdx !== -1) {
              const current = Number(updated[fIdx][stockColIdx]) || 0;
              updated[fIdx][stockColIdx] = Math.max(
                0,
                Number((current - perFlavor).toFixed(1))
              );
            }
          });
        }

        // Deduct add-on sachets (pcs)
        const addOnsObj = cartItem.addOns || {};
        if (addOnsObj && typeof addOnsObj === "object" && !Array.isArray(addOnsObj)) {
          Object.entries(addOnsObj).forEach(([addOnName, qtyRaw]) => {
            const qty = Number(qtyRaw) || 0;
            if (qty <= 0) return;
            const aIdx = updated.findIndex(
              (r) => String(r[0]).trim().toLowerCase() === addOnName.trim().toLowerCase()
            );
            if (aIdx !== -1) {
              const current = Number(updated[aIdx][stockColIdx]) || 0;
              updated[aIdx][stockColIdx] = Math.max(0, current - qty);
            }
          });
        }
      });

      saveCache("dots_inventory", updated);
      return updated;
    });
  };

  const handleItemClick = (item: any) => {
    if (item.isCombo) setSelectedSize(null);
    else {
      if (checkStock(item.name) <= 0) return alert(`Out of stock in ${user.branch}!`);
      setSelectedSize(item);
    }
    setActiveItem(item);
    setSelectedFlavors(item.presetFlavors || []);

    const presetMap: Record<string, number> = {};
    (item.presetAddOns || []).forEach((a: string) => {
      if (a) presetMap[a] = 1;
    });
    setSelectedAddOns(presetMap);
    setIsFlavorModalOpen(true);
  };

  const handleSizeSelectForCombo = (size: any) => {
    if (checkStock(size.name) <= 0) return alert(`Out of stock for size ${size.name}!`);
    if (selectedFlavors.length > size.maxFlavors) {
      setSelectedFlavors(selectedFlavors.slice(0, size.maxFlavors));
      alert(
        `${size.name} allows up to ${size.maxFlavors} flavors. Kept the first ${size.maxFlavors} selected flavor(s).`
      );
    }
    setSelectedSize(size);
  };

  const toggleFlavor = (flavor: string) => {
    if (selectedFlavors.includes(flavor)) {
      setSelectedFlavors(selectedFlavors.filter((f) => f !== flavor));
    } else {
      const maxAllowed = selectedSize?.maxFlavors ?? 999;
      if (selectedFlavors.length >= maxAllowed) {
        return alert(
          `${selectedSize?.name || "This cup"} allows max ${maxAllowed} flavors.`
        );
      }
      setSelectedFlavors([...selectedFlavors, flavor]);
    }
  };

  const addAddOnPc = (addOn: string) => {
    const stockPcs = getAddOnStockPcs(addOn);
    const current = selectedAddOns[addOn] || 0;
    if (stockPcs <= 0) {
      return alert(`${addOn} is out of stock in ${user.branch}!`);
    }
    if (current >= stockPcs) {
      return alert(`Only ${stockPcs} pc(s) of ${addOn} left in stock.`);
    }
    setSelectedAddOns((prev) => ({
      ...prev,
      [addOn]: current + 1,
    }));
  };

  const removeAddOnPc = (addOn: string) => {
    setSelectedAddOns((prev) => {
      const next = { ...prev };
      const cur = next[addOn] || 0;
      if (cur <= 1) delete next[addOn];
      else next[addOn] = cur - 1;
      return next;
    });
  };

  const confirmAddToCart = () => {
    if (selectedFlavors.length === 0) return alert(`Please select at least 1 flavor.`);
    if (!selectedSize) return alert(`Please select a size for this combo.`);

    const maxAllowed = selectedSize.maxFlavors ?? 999;
    if (selectedFlavors.length > maxAllowed) {
      return alert(`${selectedSize.name} allows max ${maxAllowed} flavors.`);
    }

    const perFlavorGrams = (selectedSize.grams || 110) / selectedFlavors.length;
    for (const fl of selectedFlavors) {
      const available = getFlavorStockGrams(fl);
      if (available < perFlavorGrams) {
        return alert(
          `Not enough ${fl} stock! Need ${Math.round(perFlavorGrams)}g, only ${formatGrams(
            available
          )} left.`
        );
      }
    }

    for (const [addOnName, qty] of Object.entries(selectedAddOns)) {
      if (qty > 0) {
        const available = getAddOnStockPcs(addOnName);
        if (available < qty) {
          return alert(
            `Not enough ${addOnName} stock! Need ${qty} pc(s), only ${available} pc(s) left.`
          );
        }
      }
    }

    const finalPrice = selectedSize.price + selectedAddOnCost;
    const cartName = activeItem.isCombo
      ? `${activeItem.name} (${selectedSize.name})`
      : activeItem.name;

    setCart((prev) => [
      ...prev,
      {
        ...activeItem,
        name: cartName,
        stockName: selectedSize.name,
        sizeGrams: selectedSize.grams || 110,
        cartId: Math.random().toString(),
        finalPrice,
        flavors: selectedFlavors,
        addOns: { ...selectedAddOns },
      },
    ]);
    setIsFlavorModalOpen(false);
  };

  const saveNewCombo = async () => {
    if (!isOnline) return alert("You need internet to create a new combo.");
    if (!newComboName) return alert("Please enter a name for the combo.");
    if (newComboFlavors.length === 0)
      return alert("Please select at least 1 preset flavor.");

    setIsSavingCombo(true);
    const payload = {
      action: "addCombo",
      name: newComboName,
      presetFlavors: newComboFlavors.join(", "),
      presetAddOns: newComboAddOns.join(", "),
      color: newComboColor,
    };

    try {
      await fetch(GOOGLE_SCRIPT_URL, {
        method: "POST",
        mode: "no-cors",
        body: JSON.stringify(payload),
        headers: { "Content-Type": "text/plain" },
      });
    } catch {}

    alert("Combo saved successfully!");
    setIsAdminModalOpen(false);
    setNewComboName("");
    setNewComboFlavors([]);
    setNewComboAddOns([]);
    setTimeout(() => fetchData(), 1000);
    setIsSavingCombo(false);
  };

  const subTotal = cart.reduce((sum, item) => sum + item.finalPrice, 0);
  const discountAmount = isSenior ? 20 : 0;
  const total = subTotal - discountAmount;
  const change = (Number(cashTendered) || 0) - total;

  const processPayment = async (paymentMethod: string) => {
    if (isProcessing) return;
    setIsProcessing(true);

    const orderId = `DC-${Date.now().toString().slice(-6)}-${Math.floor(
      Math.random() * 900 + 100
    )}`;

    const itemsString = cart
      .map((item) => {
        const perFl =
          item.sizeGrams && item.flavors.length
            ? Math.round(item.sizeGrams / item.flavors.length)
            : null;
        const flavText = item.flavors
          .map((f: string) => (perFl ? `${f} (${perFl}g)` : f))
          .join(", ");
        const addOnText = formatAddOnsText(item.addOns);
        return `${item.name} (${flavText}${
          addOnText ? ` + ${addOnText}` : ""
        })`;
      })
      .join(" | ");

    const finalPaymentString = isSenior
      ? `${paymentMethod} (Senior/PWD ₱20 OFF - Name: ${seniorName}, ID: ${seniorId}, PWDCare Ref: ${pwdCareRef})`
      : paymentMethod;

    const orderData: any = {
      orderId,
      branch: user.branch,
      cashier: user.name,
      items: itemsString,
      total,
      payment: finalPaymentString,
      cartItems: cart,
    };

    savePendingOrder({
      orderId,
      payload: orderData,
      createdAt: Date.now(),
    });

    deductLocalStock(cart);
    refreshPendingCount();

    if (navigator.onLine) {
      onSyncNow();
    }

    setLastOrder({
      orderId,
      subTotal,
      discountAmount,
      isSenior,
      seniorName,
      seniorId,
      pwdCareRef,
      total,
      paymentMethod: finalPaymentString,
      change: paymentMethod === "Cash" ? change : 0,
      items: itemsString,
      cash: Number(cashTendered) || 0,
      branch: user.branch,
    });

    setPaymentStage("receipt");
    setCart([]);
    setCashTendered("");
    setIsSenior(false);
    setIsPwdVerified(false);
    setSeniorName("");
    setSeniorId("");
    setPwdCareRef("");
    setIsProcessing(false);
  };

  return (
    <div className="flex h-[100dvh] bg-[#F8F0FC] relative flex-col overflow-hidden">
      <div className="bg-white px-4 sm:px-8 py-3 shadow-sm flex justify-between items-center z-20 shrink-0 gap-2">
        <div className="flex items-center gap-2 sm:gap-3 flex-wrap">
          <h1 className="text-lg sm:text-2xl font-extrabold text-[#9B51E0]">
            Dots Cool POS
          </h1>
          <span className="bg-blue-100 text-blue-800 px-2 sm:px-3 py-1 rounded-full text-xs sm:text-sm font-bold">
            {user.branch}
          </span>

          <span
            className={`px-2 py-1 rounded-full text-[10px] sm:text-xs font-bold ${
              isOnline ? "bg-green-100 text-green-700" : "bg-orange-100 text-orange-700"
            }`}
          >
            {isOnline ? "🟢 Online" : "🟠 Offline"}
          </span>

          {pendingCount > 0 && (
            <button
              onClick={onSyncNow}
              disabled={!isOnline || isSyncing}
              className={`px-2 sm:px-3 py-1 rounded-full text-[10px] sm:text-xs font-bold ${
                isOnline
                  ? "bg-yellow-200 text-yellow-900 hover:bg-yellow-300"
                  : "bg-gray-200 text-gray-600"
              }`}
            >
              {isSyncing ? "🔄 Syncing..." : `⏳ ${pendingCount} pending sync`}
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 sm:gap-4">
          <span className="font-bold text-gray-600 text-xs sm:text-base hidden sm:inline">
            Hi, {user.name} ({user.role})
          </span>
          <button
            onClick={onLogout}
            className="text-xs sm:text-sm bg-red-100 text-red-600 px-3 sm:px-4 py-1.5 sm:py-2 rounded-full font-bold hover:bg-red-200 touch-manipulation"
          >
            Logout
          </button>
        </div>
      </div>

      <div className="flex flex-1 overflow-hidden flex-col md:flex-row">
        <div className="w-full md:w-2/3 p-4 sm:p-8 flex flex-col overflow-y-auto flex-1">
          <div className="flex justify-between items-center mb-4 sm:mb-6">
            <h2 className="text-xl sm:text-2xl font-bold text-gray-700">Menu</h2>
            {user.role === "Admin" && (
              <button
                onClick={() => {
                  if (!isOnline) return alert("Connect to Wi-Fi to create a new combo.");
                  setIsAdminModalOpen(true);
                }}
                className="bg-[#FFDE00] text-gray-900 px-3 sm:px-4 py-2 rounded-xl font-bold shadow-md hover:scale-105 active:scale-95 transition-all text-sm sm:text-base touch-manipulation"
              >
                + New Combo
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 sm:gap-6 pb-24 md:pb-0">
            {MENU.map((item: any) => {
              const stock = item.isCombo ? 0 : checkStock(item.name);
              const isOutOfStock = !item.isCombo && stock <= 0;
              return (
                <button
                  key={item.id}
                  onClick={() => handleItemClick(item)}
                  disabled={isOutOfStock}
                  className={`text-white p-3 sm:p-4 rounded-2xl shadow-lg transition-all flex flex-col justify-center items-center h-32 sm:h-40 relative touch-manipulation ${
                    isOutOfStock
                      ? "opacity-50 grayscale cursor-not-allowed"
                      : "hover:scale-105 active:scale-95"
                  } ${item.color.startsWith("bg-") ? item.color : ""}`}
                  style={item.color.startsWith("#") ? { backgroundColor: item.color } : {}}
                >
                  <span className="text-base sm:text-xl font-extrabold text-center leading-tight">
                    {item.name}
                  </span>
                  <span className="text-base sm:text-xl mt-1 font-semibold">
                    {item.isCombo ? "Combo" : `₱${item.price}`}
                  </span>
                  <span className="text-[10px] sm:text-xs mt-2 bg-black/20 px-2 py-1 rounded-full">
                    {item.isCombo
                      ? "Select Size"
                      : stock > 0
                      ? `${stock} pcs`
                      : "Out of Stock"}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {!showMobileOrder && (
          <div className="md:hidden fixed bottom-0 left-0 right-0 bg-white border-t-2 border-[#FF66C4] p-3 flex items-center justify-between shadow-2xl z-30">
            <button onClick={() => setShowMobileOrder(true)} className="flex flex-col items-start">
              <span className="text-xs font-bold text-gray-500">
                Order ({cart.length} items)
              </span>
              <span className="text-xl font-extrabold text-[#9B51E0]">
                ₱{total.toFixed(2)}
              </span>
            </button>
            <button
              onClick={() => {
                if (cart.length === 0) return;
                setShowMobileOrder(true);
              }}
              disabled={cart.length === 0}
              className={`px-6 py-3 rounded-xl text-lg font-bold text-white ${
                cart.length === 0 ? "bg-gray-300" : "bg-[#FF66C4]"
              }`}
            >
              View Order
            </button>
          </div>
        )}

        <div
          className={`bg-white p-4 sm:p-6 shadow-2xl flex flex-col md:w-1/3 md:rounded-l-3xl md:border-l-4 border-[#FF66C4] z-30 ${
            showMobileOrder ? "fixed inset-0 md:static" : "hidden md:flex"
          }`}
        >
          <h2 className="text-2xl font-bold text-gray-800 mb-4 flex justify-between items-center">
            Order
            <div className="flex gap-2">
              <button
                onClick={() => setCart([])}
                className="text-sm bg-red-100 text-red-600 px-3 py-1 rounded-full"
              >
                Clear
              </button>
              <button
                onClick={() => setShowMobileOrder(false)}
                className="md:hidden text-sm bg-gray-200 text-gray-700 px-3 py-1 rounded-full font-bold"
              >
                Close
              </button>
            </div>
          </h2>

          <div className="flex-1 overflow-y-auto">
            {cart.length === 0 ? (
              <p className="text-gray-400 text-center mt-10 text-lg">
                Tap items to add
              </p>
            ) : (
              <ul className="space-y-3">
                {cart.map((item) => (
                  <li
                    key={item.cartId}
                    className="flex justify-between items-start bg-gray-50 p-3 rounded-xl border"
                  >
                    <div className="flex-1">
                      <div className="flex justify-between pr-4">
                        <p className="font-bold text-gray-800">{item.name}</p>
                        <p className="font-bold text-gray-800">₱{item.finalPrice}</p>
                      </div>
                      <p className="text-xs text-[#9B51E0] font-bold mt-1">
                        {item.flavors
                          .map((f: string) =>
                            item.sizeGrams && item.flavors.length
                              ? `${f} (${Math.round(item.sizeGrams / item.flavors.length)}g)`
                              : f
                          )
                          .join(" + ")}
                      </p>
                      {Object.keys(item.addOns || {}).length > 0 && (
                        <p className="text-xs text-pink-500 font-bold">
                          + {formatAddOnsText(item.addOns)}
                        </p>
                      )}
                    </div>
                    <button
                      onClick={() => setCart(cart.filter((c) => c.cartId !== item.cartId))}
                      className="text-red-500 font-bold text-2xl px-2 touch-manipulation"
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {cart.length > 0 && (
            <div className="mt-4 mb-2">
              <button
                onClick={() => {
                  if (isSenior) {
                    setIsSenior(false);
                    setIsPwdVerified(false);
                    setSeniorName("");
                    setSeniorId("");
                    setPwdCareRef("");
                  } else {
                    setIsSeniorModalOpen(true);
                  }
                }}
                className={`w-full py-3 rounded-xl font-bold border-2 transition-colors flex justify-between items-center px-4 ${
                  isSenior
                    ? "bg-green-100 border-green-500 text-green-700"
                    : "bg-white border-gray-300 text-gray-500 hover:bg-gray-50"
                }`}
              >
                <span>Senior / PWD (₱20 OFF)</span>
                <span>{isSenior ? "✅ VERIFIED" : "ADD"}</span>
              </button>
            </div>
          )}

          <div className="mt-2 border-t pt-4">
            <div className="flex justify-between items-center mb-2 text-gray-600 font-bold text-base sm:text-lg">
              <span>Total:</span>
              <div className="flex items-center gap-1 sm:gap-2">
                {isSenior ? (
                  <>
                    <span className="text-gray-400 line-through text-xs sm:text-sm">
                      ₱{subTotal.toFixed(2)}
                    </span>
                    <span>-</span>
                    <span className="text-green-500 text-xs sm:text-sm">₱20.00</span>
                    <span>=</span>
                    <span className="text-2xl sm:text-4xl font-extrabold text-[#9B51E0]">
                      ₱{total.toFixed(2)}
                    </span>
                  </>
                ) : (
                  <span className="text-2xl sm:text-4xl font-extrabold text-[#9B51E0]">
                    ₱{total.toFixed(2)}
                  </span>
                )}
              </div>
            </div>
            <button
              onClick={() => setPaymentStage("select")}
              disabled={cart.length === 0}
              className={`w-full mt-4 py-4 rounded-2xl text-xl sm:text-2xl font-bold text-white shadow-lg touch-manipulation ${
                cart.length === 0 ? "bg-gray-300" : "bg-[#FF66C4]"
              }`}
            >
              CHARGE
            </button>
          </div>
        </div>
      </div>

      {isFlavorModalOpen && activeItem && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-2 sm:p-4">
          <div className="bg-white rounded-3xl p-4 sm:p-6 max-w-2xl w-full max-h-[92dvh] overflow-y-auto">
            <div className="flex justify-between mb-2">
              <h2 className="text-2xl sm:text-3xl font-bold text-[#9B51E0]">
                {activeItem.name}
              </h2>
              <button
                onClick={() => setIsFlavorModalOpen(false)}
                className="text-3xl font-bold px-2"
              >
                ×
              </button>
            </div>

            {activeItem.isCombo && (
              <div className="mb-4 sm:mb-6 bg-blue-50 p-3 sm:p-4 rounded-xl border border-blue-200">
                <p className="text-blue-800 font-bold mb-2 sm:mb-3">
                  Select Size for this Combo:
                </p>
                <div className="grid grid-cols-3 gap-2">
                  {BASE_SIZES.map((size) => (
                    <button
                      key={size.id}
                      onClick={() => handleSizeSelectForCombo(size)}
                      className={`py-2 sm:py-3 rounded-xl font-bold border-2 transition-all text-sm sm:text-base ${
                        selectedSize?.name === size.name
                          ? "bg-[#00B4D8] text-white border-[#00B4D8]"
                          : "bg-white text-gray-700 border-gray-200"
                      }`}
                    >
                      {size.name} <br /> ₱{size.price}
                      <br />
                      <span className="text-[10px] font-normal">
                        {size.cc}cc / {size.grams}g •{" "}
                        {size.maxFlavors >= 999
                          ? "Any flavors"
                          : `Max ${size.maxFlavors} flavors`}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <p className="text-xs text-[#9B51E0] font-bold mb-2">
              {selectedSize
                ? `Cup: ${selectedSize.name} (${selectedSize.cc}cc / ${selectedSize.grams}g) • ${
                    selectedSize.maxFlavors >= 999
                      ? "Any number of flavors"
                      : `Up to ${selectedSize.maxFlavors} flavors`
                  }`
                : "Select a size to see cup weight & flavor limit"}
            </p>

            <p className="text-gray-500 mb-2 font-medium text-sm sm:text-base">
              Select Flavors (
              {selectedSize
                ? selectedSize.maxFlavors >= 999
                  ? `Selected: ${selectedFlavors.length} • No limit`
                  : `Selected: ${selectedFlavors.length}/${selectedSize.maxFlavors}`
                : "Select size first"}
              )
            </p>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 sm:gap-3 mb-4 sm:mb-6">
              {FLAVORS.map((flavor) => {
                const stockG = getFlavorStockGrams(flavor);
                const totalCupGrams = selectedSize?.grams || 110;
                const maxAllowed = selectedSize?.maxFlavors ?? 999;
                const isSelected = selectedFlavors.includes(flavor);
                const limitReached =
                  !isSelected && selectedFlavors.length >= maxAllowed && maxAllowed < 999;

                const selectedCount = isSelected
                  ? selectedFlavors.length
                  : selectedFlavors.length + 1;
                const neededPerFlavor = totalCupGrams / Math.max(1, selectedCount);
                const notEnough = stockG < neededPerFlavor;

                return (
                  <button
                    key={flavor}
                    disabled={limitReached}
                    onClick={() => toggleFlavor(flavor)}
                    className={`p-2 rounded-xl font-bold border-2 text-xs sm:text-sm flex flex-col items-center justify-center transition-all ${
                      isSelected
                        ? "bg-[#9B51E0] text-white border-[#9B51E0]"
                        : limitReached
                        ? "bg-gray-100 text-gray-300 border-gray-200 cursor-not-allowed"
                        : notEnough
                        ? "bg-red-50 text-red-400 border-red-200"
                        : "bg-gray-50 text-gray-700 hover:border-[#9B51E0]"
                    }`}
                  >
                    <span>{flavor}</span>
                    <span
                      className={`text-[10px] font-normal mt-0.5 ${
                        isSelected
                          ? "text-purple-100"
                          : limitReached
                          ? "text-gray-300"
                          : "text-gray-500"
                      }`}
                    >
                      {formatGrams(stockG)} left
                    </span>
                  </button>
                );
              })}
            </div>

            <p className="text-gray-500 mb-2 font-medium text-sm sm:text-base">
              Add-ons (₱{ADD_ON_PRICE_PER_PC} / pc)
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 sm:gap-3 mb-6">
              {ADD_ONS.map((addOn) => {
                const qty = selectedAddOns[addOn] || 0;
                const stockPcs = getAddOnStockPcs(addOn);
                const outOfStock = stockPcs <= 0;
                const limitReached = qty >= stockPcs;

                return (
                  <div
                    key={addOn}
                    className={`p-2.5 rounded-xl font-bold text-xs sm:text-sm border-2 flex items-center justify-between gap-2 ${
                      outOfStock
                        ? "bg-red-50 border-red-200 text-red-400 opacity-70"
                        : qty > 0
                        ? "bg-[#FFF8CC] border-[#FFDE00] text-gray-900"
                        : "bg-gray-50 border-gray-200 text-gray-700"
                    }`}
                  >
                    <div className="flex flex-col text-left">
                      <span>{addOn}</span>
                      <span className="text-[10px] font-normal text-gray-500">
                        ₱{ADD_ON_PRICE_PER_PC} / pc •{" "}
                        {outOfStock ? "Out of stock" : `${stockPcs} pcs left`}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => removeAddOnPc(addOn)}
                        disabled={qty === 0 || outOfStock}
                        className={`w-8 h-8 rounded-lg font-bold text-lg flex items-center justify-center ${
                          qty === 0 || outOfStock
                            ? "bg-gray-200 text-gray-400"
                            : "bg-white border border-gray-300 text-red-600 active:scale-95"
                        }`}
                      >
                        −
                      </button>
                      <span className="w-6 text-center text-base">{qty}</span>
                      <button
                        type="button"
                        onClick={() => addAddOnPc(addOn)}
                        disabled={outOfStock || limitReached}
                        className={`w-8 h-8 rounded-lg font-bold text-lg flex items-center justify-center ${
                          outOfStock || limitReached
                            ? "bg-gray-200 text-gray-400"
                            : "bg-[#9B51E0] text-white active:scale-95"
                        }`}
                      >
                        +
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <button
              onClick={confirmAddToCart}
              disabled={
                selectedFlavors.length === 0 ||
                !selectedSize ||
                selectedFlavors.length > (selectedSize?.maxFlavors ?? 999)
              }
              className={`w-full py-4 rounded-xl text-lg sm:text-2xl font-bold text-white ${
                selectedFlavors.length > 0 &&
                selectedSize &&
                selectedFlavors.length <= (selectedSize?.maxFlavors ?? 999)
                  ? "bg-[#00B4D8]"
                  : "bg-gray-300"
              }`}
            >
              Add to Order (₱
              {selectedSize ? selectedSize.price + selectedAddOnCost : 0})
              {totalSelectedAddOnPcs > 0 ? ` • ${totalSelectedAddOnPcs} pc add-on(s)` : ""}
            </button>
          </div>
        </div>
      )}

      {/* SENIOR / PWD + PWDCARE VERIFICATION (NO PHOTO) */}
      {isSeniorModalOpen && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-3">
          <div className="bg-white rounded-3xl p-5 sm:p-6 max-w-md w-full shadow-2xl max-h-[92dvh] overflow-y-auto">
            <h2 className="text-xl sm:text-2xl font-bold text-gray-800 mb-2">
              Senior / PWD Verification
            </h2>
            <p className="text-gray-500 mb-4 text-sm">
              Verify the buyer&apos;s ID via PWDCare / DOH Portal before applying the ₱20 discount.
            </p>

            <a
              href={PWDCARE_VERIFY_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="block w-full text-center bg-blue-500 hover:bg-blue-600 text-white py-3 rounded-xl font-bold mb-4"
            >
              1. Open PWDCare / DOH Verification
            </a>

            <label className="block text-gray-600 font-bold mb-1 text-sm">
              Buyer&apos;s Name (as on ID)
            </label>
            <input
              type="text"
              value={seniorName}
              onChange={(e) => {
                setSeniorName(e.target.value);
                setIsPwdVerified(false);
              }}
              placeholder="e.g. Juan Dela Cruz"
              className="w-full border-2 border-gray-300 rounded-xl p-3 mb-3 font-bold text-base focus:outline-none focus:border-[#9B51E0]"
            />

            <label className="block text-gray-600 font-bold mb-1 text-sm">
              Senior / PWD ID Number
            </label>
            <input
              type="text"
              value={seniorId}
              onChange={(e) => {
                setSeniorId(e.target.value);
                setIsPwdVerified(false);
              }}
              placeholder="e.g. 1234-5678"
              className="w-full border-2 border-gray-300 rounded-xl p-3 mb-3 font-bold text-base focus:outline-none focus:border-[#9B51E0]"
            />

            <label className="block text-gray-600 font-bold mb-1 text-sm">
              PWDCare / Verification Ref Code
            </label>
            <input
              type="text"
              value={pwdCareRef}
              onChange={(e) => {
                setPwdCareRef(e.target.value);
                setIsPwdVerified(false);
              }}
              placeholder="Enter verification code / reference"
              className="w-full border-2 border-gray-300 rounded-xl p-3 mb-4 font-bold text-base focus:outline-none focus:border-[#9B51E0]"
            />

            <button
              type="button"
              onClick={() => {
                if (!seniorName || !seniorId || !pwdCareRef) {
                  return alert("Please fill in Name, ID Number, and PWDCare Ref Code.");
                }
                setIsPwdVerified(!isPwdVerified);
              }}
              className={`w-full py-3 rounded-xl font-bold border-2 mb-4 flex justify-between items-center px-4 ${
                isPwdVerified
                  ? "bg-green-100 border-green-500 text-green-700"
                  : "bg-gray-50 border-gray-300 text-gray-600"
              }`}
            >
              <span>2. Mark PWDCare Verification Confirmed</span>
              <span>{isPwdVerified ? "✅ VERIFIED" : "PENDING"}</span>
            </button>

            <div className="flex gap-2">
              <button
                onClick={() => {
                  setIsSeniorModalOpen(false);
                  setIsSenior(false);
                  setIsPwdVerified(false);
                  setSeniorName("");
                  setSeniorId("");
                  setPwdCareRef("");
                }}
                className="w-1/3 bg-gray-200 text-gray-700 py-3 rounded-xl font-bold"
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  if (!seniorName || !seniorId || !pwdCareRef) {
                    return alert("Please enter Name, ID Number, and PWDCare Ref Code.");
                  }
                  if (!isPwdVerified) {
                    return alert("Please confirm PWDCare verification first.");
                  }
                  setIsSenior(true);
                  setIsSeniorModalOpen(false);
                }}
                disabled={!isPwdVerified}
                className={`w-2/3 py-3 rounded-xl font-bold text-base sm:text-lg ${
                  isPwdVerified
                    ? "bg-green-500 text-white"
                    : "bg-gray-300 text-gray-500 cursor-not-allowed"
                }`}
              >
                Apply ₱20 Discount
              </button>
            </div>
          </div>
        </div>
      )}

      {isAdminModalOpen && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-3">
          <div className="bg-white rounded-3xl p-5 sm:p-6 max-w-2xl w-full max-h-[92dvh] overflow-y-auto shadow-2xl">
            <h2 className="text-2xl sm:text-3xl font-bold text-gray-800 mb-4 sm:mb-6">
              Create New Combo
            </h2>

            <label className="block text-gray-600 font-bold mb-2">
              Combo Name
            </label>
            <input
              type="text"
              value={newComboName}
              onChange={(e) => setNewComboName(e.target.value)}
              placeholder="e.g. Strawberry Dream"
              className="w-full border-2 border-gray-300 rounded-xl p-3 mb-5 font-bold text-base sm:text-lg focus:outline-none focus:border-[#9B51E0]"
            />

            <label className="block text-gray-600 font-bold mb-2">
              Preset Flavors
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-5">
              {FLAVORS.map((flavor) => (
                <button
                  key={flavor}
                  onClick={() => {
                    if (newComboFlavors.includes(flavor))
                      setNewComboFlavors(newComboFlavors.filter((f) => f !== flavor));
                    else setNewComboFlavors([...newComboFlavors, flavor]);
                  }}
                  className={`p-2 rounded-lg font-bold text-xs sm:text-sm border-2 ${
                    newComboFlavors.includes(flavor)
                      ? "bg-[#9B51E0] text-white border-[#9B51E0]"
                      : "bg-gray-50 text-gray-700"
                  }`}
                >
                  {flavor}
                </button>
              ))}
            </div>

            <label className="block text-gray-600 font-bold mb-2">
              Preset Add-ons
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-5">
              {ADD_ONS.map((addOn) => (
                <button
                  key={addOn}
                  onClick={() => {
                    if (newComboAddOns.includes(addOn))
                      setNewComboAddOns(newComboAddOns.filter((a) => a !== addOn));
                    else setNewComboAddOns([...newComboAddOns, addOn]);
                  }}
                  className={`p-2 rounded-lg font-bold text-xs sm:text-sm border-2 ${
                    newComboAddOns.includes(addOn)
                      ? "bg-[#FFDE00] text-gray-900 border-[#FFDE00]"
                      : "bg-gray-50 text-gray-700"
                  }`}
                >
                  {addOn}
                </button>
              ))}
            </div>

            <label className="block text-gray-600 font-bold mb-2">
              Button Color
            </label>
            <div className="flex items-center gap-4 mb-6">
              <input
                type="color"
                value={newComboColor}
                onChange={(e) => setNewComboColor(e.target.value)}
                className="w-20 h-14 rounded-xl cursor-pointer border-2 border-gray-300 p-1 bg-white"
              />
              <span className="font-bold text-gray-500">{newComboColor}</span>
            </div>

            <div className="flex gap-2">
              <button
                onClick={() => setIsAdminModalOpen(false)}
                className="w-1/3 bg-gray-200 text-gray-700 py-3 rounded-xl font-bold"
              >
                Cancel
              </button>
              <button
                onClick={saveNewCombo}
                disabled={isSavingCombo}
                className="w-2/3 bg-[#FF66C4] text-white py-3 rounded-xl font-bold text-lg"
              >
                {isSavingCombo ? "Saving..." : "Save Combo"}
              </button>
            </div>
          </div>
        </div>
      )}

      {paymentStage !== "none" && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-3 sm:p-4">
          {paymentStage === "select" && (
            <div className="bg-white rounded-3xl p-6 sm:p-8 max-w-lg w-full text-center shadow-2xl">
              <h2 className="text-2xl sm:text-3xl font-bold text-gray-800 mb-2">
                Total Due
              </h2>
              <p className="text-4xl sm:text-5xl font-extrabold text-[#9B51E0] mb-6 sm:mb-8">
                ₱{total.toFixed(2)}
              </p>
              <div className="flex flex-col gap-3 sm:gap-4">
                <button
                  onClick={() => setPaymentStage("cash")}
                  className="bg-green-500 text-white py-4 rounded-xl text-xl sm:text-2xl font-bold shadow-lg touch-manipulation"
                >
                  Cash Payment
                </button>
                <button
                  onClick={() => setPaymentStage("gcash")}
                  className="bg-blue-500 text-white py-4 rounded-xl text-xl sm:text-2xl font-bold shadow-lg touch-manipulation"
                >
                  GCash Payment
                </button>
                <button
                  onClick={() => setPaymentStage("none")}
                  className="text-gray-500 mt-2 font-bold py-2"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {paymentStage === "cash" && (
            <div className="bg-white rounded-3xl p-4 sm:p-6 max-w-md w-full shadow-2xl max-h-[92dvh] overflow-y-auto">
              <div className="text-center mb-3 sm:mb-4">
                <p className="text-gray-500 font-bold">
                  Total Due: ₱{total.toFixed(2)}
                </p>
                <h2 className="text-4xl sm:text-5xl font-extrabold text-green-600 mt-2">
                  ₱{cashTendered || "0"}
                </h2>
                <p
                  className={`text-lg sm:text-xl font-bold mt-2 ${
                    change >= 0 ? "text-blue-500" : "text-red-500"
                  }`}
                >
                  Change: ₱{change > 0 ? change.toFixed(2) : "0"}
                </p>
              </div>
              <div className="grid grid-cols-3 gap-2 mb-3 sm:mb-4">
                {["1", "2", "3", "4", "5", "6", "7", "8", "9", "00", "0", "⌫"].map(
                  (btn) => (
                    <button
                      key={btn}
                      onClick={() => {
                        if (btn === "⌫") setCashTendered(cashTendered.slice(0, -1));
                        else setCashTendered(cashTendered + btn);
                      }}
                      className="bg-gray-100 text-gray-800 py-3 sm:py-4 rounded-xl text-xl sm:text-2xl font-bold active:bg-gray-300 touch-manipulation"
                    >
                      {btn}
                    </button>
                  )
                )}
              </div>
              <div className="grid grid-cols-4 gap-2 mb-5">
                {[20, 50, 100, 200, 500, 1000].map((amt) => (
                  <button
                    key={amt}
                    onClick={() => setCashTendered(amt.toString())}
                    className="bg-gray-200 text-gray-800 py-2 rounded-lg text-xs sm:text-sm font-bold touch-manipulation"
                  >
                    {amt}
                  </button>
                ))}
                <button
                  onClick={() => setCashTendered(total.toString())}
                  className="col-span-2 bg-yellow-200 text-gray-900 py-2 rounded-lg text-xs sm:text-sm font-bold touch-manipulation"
                >
                  Exact
                </button>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => setPaymentStage("select")}
                  className="w-1/3 bg-gray-200 text-gray-700 py-3 sm:py-4 rounded-xl font-bold"
                >
                  Back
                </button>
                <button
                  onClick={() => processPayment("Cash")}
                  disabled={change < 0 || isProcessing}
                  className={`w-2/3 py-3 sm:py-4 rounded-xl text-white font-bold text-lg sm:text-xl ${
                    change >= 0 && !isProcessing ? "bg-green-500" : "bg-gray-300"
                  }`}
                >
                  {isProcessing ? "Saving..." : "Confirm"}
                </button>
              </div>
            </div>
          )}

          {paymentStage === "gcash" && (
            <div className="bg-white rounded-3xl p-5 sm:p-8 max-w-md w-full text-center shadow-2xl max-h-[92dvh] overflow-y-auto">
              <h2 className="text-xl sm:text-2xl font-bold text-blue-600 mb-2">
                Scan to Pay via GCash
              </h2>
              <p className="text-gray-500 mb-4 sm:mb-6">
                Amount: ₱{total.toFixed(2)}
              </p>
              <div className="bg-gray-50 p-4 rounded-xl border-2 border-dashed border-blue-300 mb-5 sm:mb-6 flex justify-center">
                <img
                  src="/gcash-qr.jpg"
                  alt="GCash QR"
                  className="w-52 h-52 sm:w-64 sm:h-64 object-contain"
                />
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => setPaymentStage("select")}
                  className="w-1/3 bg-gray-200 text-gray-700 py-3 sm:py-4 rounded-xl font-bold"
                >
                  Back
                </button>
                <button
                  onClick={() => processPayment("GCash")}
                  disabled={isProcessing}
                  className={`w-2/3 text-white py-3 sm:py-4 rounded-xl font-bold text-base sm:text-xl ${
                    isProcessing ? "bg-gray-300" : "bg-blue-500"
                  }`}
                >
                  {isProcessing ? "Saving..." : "Payment Received"}
                </button>
              </div>
            </div>
          )}

          {paymentStage === "receipt" && lastOrder && (
            <div className="bg-white rounded-3xl p-4 sm:p-6 max-w-sm w-full shadow-2xl relative max-h-[92dvh] overflow-y-auto">
              <div ref={receiptRef} className="bg-white p-2">
                <div className="text-center mb-4 sm:mb-6">
                  <h2 className="text-2xl sm:text-3xl font-extrabold text-[#9B51E0]">
                    Dots Cool
                  </h2>
                  <p className="text-gray-400 text-xs sm:text-sm">
                    {lastOrder.branch} | {user.name}
                  </p>
                </div>

                <div className="bg-gray-50 p-3 sm:p-4 rounded-xl border border-dashed border-gray-300 font-mono text-xs sm:text-sm mb-2">
                  <p className="flex justify-between text-gray-500">
                    <span>Order ID:</span> <span>{lastOrder.orderId}</span>
                  </p>
                  <p className="flex justify-between text-gray-500 mb-2">
                    <span>Date:</span>
                    <span>{new Date().toLocaleDateString()}</span>
                  </p>
                  <div className="border-t border-dashed border-gray-300 my-2"></div>

                  <div className="mb-2">
                    {lastOrder.items.split(" | ").map((item: string, i: number) => (
                      <p key={i} className="text-gray-800 font-bold mb-1">
                        • {item}
                      </p>
                    ))}
                  </div>

                  <div className="border-t border-dashed border-gray-300 my-2"></div>

                  {lastOrder.isSenior && (
                    <>
                      <p className="flex justify-between text-gray-500 text-xs">
                        <span>Subtotal:</span>
                        <span>₱{lastOrder.subTotal.toFixed(2)}</span>
                      </p>
                      <p className="flex justify-between text-green-600 text-xs mb-1">
                        <span>Senior/PWD Disc:</span>
                        <span>-₱20.00</span>
                      </p>
                      <p className="flex justify-between text-gray-800 text-xs mb-1">
                        <span>Buyer:</span> <span>{lastOrder.seniorName}</span>
                      </p>
                      <p className="flex justify-between text-gray-800 text-xs mb-1">
                        <span>ID No:</span> <span>{lastOrder.seniorId}</span>
                      </p>
                      <p className="flex justify-between text-gray-800 text-xs mb-2">
                        <span>PWDCare Ref:</span> <span>{lastOrder.pwdCareRef}</span>
                      </p>
                    </>
                  )}

                  <p className="flex justify-between font-bold text-base sm:text-lg mt-2 text-black border-t border-dashed border-gray-300 pt-2">
                    <span>TOTAL:</span> <span>₱{lastOrder.total.toFixed(2)}</span>
                  </p>
                  <p className="flex justify-between text-gray-600 mt-2">
                    <span>Paid via:</span>
                    <span className="text-right">{lastOrder.paymentMethod}</span>
                  </p>
                  {lastOrder.paymentMethod.includes("Cash") && (
                    <>
                      <p className="flex justify-between text-gray-600">
                        <span>Cash:</span> <span>₱{lastOrder.cash}</span>
                      </p>
                      <p className="flex justify-between text-gray-800 font-bold">
                        <span>Change:</span>
                        <span>₱{lastOrder.change.toFixed(2)}</span>
                      </p>
                    </>
                  )}
                  {pendingCount > 0 && (
                    <p className="text-center text-[10px] text-orange-500 mt-2 font-bold">
                      Saved offline — will auto-sync when Wi-Fi returns
                    </p>
                  )}
                </div>

                <p className="text-center text-xs text-gray-400 mt-4">
                  Thank you for visiting!
                  <br />
                  Please come again.
                </p>
              </div>

              <div className="mt-4 flex flex-col gap-2">
                <button
                  onClick={() => saveReceiptImage()}
                  className="w-full bg-gray-200 text-gray-800 py-3 rounded-xl font-bold text-sm sm:text-base touch-manipulation"
                >
                  Save / Download Receipt
                </button>

                <button
                  onClick={() => setPaymentStage("none")}
                  className="w-full bg-[#FF66C4] text-white py-4 rounded-xl text-xl font-bold touch-manipulation"
                >
                  Done
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}