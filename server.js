const express = require('express');
const mysql = require('mysql2');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const app = express();
const PORT = 5000;

// Middleware
app.use(cors({ origin: 'http://localhost:3000', credentials: true }));
app.use(express.json());

// Database connection
const db = mysql.createConnection({
    host: 'localhost',
    user: 'root',
    password: '',
    database: 'makoae_wasco_db'
});

db.connect((err) => {
    if (err) {
        console.error('❌ Database connection failed:', err);
        return;
    }
    console.log('✅ Connected to database');
});

// ============================================
// MIDDLEWARE
// ============================================
const verifyToken = (req, res, next) => {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ error: 'Access denied' });
    try {
        const decoded = jwt.verify(token, 'secret_key');
        req.user = decoded;
        next();
    } catch (error) {
        return res.status(401).json({ error: 'Invalid token' });
    }
};

const isAdmin = (req, res, next) => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
    next();
};

// ============================================
// AUTHENTICATION
// ============================================
app.post('/api/auth/register', (req, res) => {
    const { username, email, password, full_name, phone, address, district } = req.body;
    
    db.query("SELECT * FROM users WHERE email = ?", [email], (err, results) => {
        if (err) return res.status(500).json({ error: err.message });
        if (results.length > 0) return res.status(400).json({ error: "❌ Email already exists!" });
        
        const hashed = bcrypt.hashSync(password, 10);
        db.query("INSERT INTO users (username, email, password_hash, full_name, role, email_verified, is_active) VALUES (?, ?, ?, ?, 'customer', 1, 1)",
            [username, email, hashed, full_name], (err, result) => {
            if (err) return res.status(500).json({ error: err.message });
            
            const userId = result.insertId;
            const account_no = 'MAK' + new Date().getFullYear() + String(userId).padStart(6, '0');
            const meter = 'MTR' + String(userId).padStart(6, '0');
            
            db.query("INSERT INTO customers (account_no, user_id, name, email, phone, address, district, meter_number) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                [account_no, userId, full_name, email, phone, address, district, meter], (err) => {
                if (err) return res.status(500).json({ error: err.message });
                
                const billNumber = 'BILL' + Date.now();
                const dueDate = new Date();
                dueDate.setDate(dueDate.getDate() + 30);
                db.query(`INSERT INTO bills (bill_number, account_no, month, year, units_consumed, water_charge, fixed_charge, total_amount, due_date, payment_status, paid_amount, remaining_amount) 
                          VALUES (?, ?, 'April', 2026, 25, 125.00, 25.00, 150.00, ?, 'pending', 0, 150.00)`,
                    [billNumber, account_no, dueDate.toISOString().slice(0, 10)], (err) => { if (err) console.error('Bill error:', err); });
                
                res.json({ success: true, message: "Registration successful!", account_no });
            });
        });
    });
});

app.post('/api/auth/login', (req, res) => {
    const { email, password } = req.body;
    db.query("SELECT * FROM users WHERE email = ?", [email], (err, results) => {
        if (err) return res.status(500).json({ error: err.message });
        if (results.length === 0) return res.status(401).json({ error: "❌ This email does not exist" });
        
        const user = results[0];
        if (!bcrypt.compareSync(password, user.password_hash)) return res.status(401).json({ error: "❌ Incorrect password" });
        
        const token = jwt.sign({ user_id: user.user_id, username: user.username, role: user.role }, 'secret_key', { expiresIn: '7d' });
        res.json({ success: true, token, user: { user_id: user.user_id, username: user.username, email: user.email, full_name: user.full_name, role: user.role } });
    });
});

// ============================================
// CUSTOMER DASHBOARD
// ============================================
app.get('/api/customer/dashboard/:user_id', (req, res) => {
    const userId = req.params.user_id;
    
    db.query("SELECT * FROM customers WHERE user_id = ?", [userId], (err, customer) => {
        if (err || customer.length === 0) return res.status(404).json({ error: "Customer not found" });
        
        const account_no = customer[0].account_no;
        
        db.query("SELECT * FROM bills WHERE account_no = ? ORDER BY year DESC, month DESC", [account_no], (err, allBills) => {
            db.query("SELECT * FROM bills WHERE account_no = ? AND remaining_amount > 0 AND payment_status != 'paid' ORDER BY due_date ASC", [account_no], (err, unpaidBills) => {
                db.query("SELECT * FROM payments WHERE account_no = ? ORDER BY payment_date DESC", [account_no], (err, payments) => {
                    db.query("SELECT * FROM water_usage WHERE account_no = ? ORDER BY reading_date DESC", [account_no], (err, usage) => {
                        db.query("SELECT * FROM leak_reports WHERE account_no = ? ORDER BY reported_date DESC", [account_no], (err, leaks) => {
                            
                            let totalPaid = 0, totalBilled = 0, totalRemaining = 0;
                            if (allBills && allBills.length > 0) {
                                allBills.forEach(b => {
                                    totalBilled += parseFloat(b.total_amount || 0);
                                    totalPaid += parseFloat(b.paid_amount || 0);
                                    totalRemaining += parseFloat(b.remaining_amount || 0);
                                });
                            }
                            
                            res.json({
                                customer: customer[0],
                                unpaid_bills: unpaidBills || [],
                                payment_history: payments || [],
                                water_usage: usage || [],
                                active_leaks: leaks || [],
                                stats: {
                                    total_paid: totalPaid,
                                    outstanding_balance: totalRemaining,
                                    total_water_used: usage ? usage.reduce((s, w) => s + (w.units_consumed || 0), 0) : 0
                                }
                            });
                        });
                    });
                });
            });
        });
    });
});

// Customer Payment Endpoint
app.post('/api/customer/pay', (req, res) => {
    const { bill_id, account_no, amount, payment_method } = req.body;
    const receipt = 'RCP' + Date.now() + Math.floor(Math.random() * 10000);
    const transId = 'TXN' + Date.now() + Math.floor(Math.random() * 10000);
    const paymentAmount = parseFloat(amount);
    
    db.query("SELECT * FROM bills WHERE bill_id = ? AND account_no = ?", [bill_id, account_no], (err, bill) => {
        if (err || bill.length === 0) return res.status(404).json({ error: "Bill not found" });
        
        const totalAmount = parseFloat(bill[0].total_amount);
        const currentPaid = parseFloat(bill[0].paid_amount || 0);
        const newPaidAmount = currentPaid + paymentAmount;
        let remainingAmount = totalAmount - newPaidAmount;
        let paymentStatus = 'pending';
        
        if (remainingAmount <= 0) {
            paymentStatus = 'paid';
            remainingAmount = 0;
        } else if (newPaidAmount > 0) {
            paymentStatus = 'partial';
        }
        
        db.query(`INSERT INTO payments (bill_id, account_no, amount_paid, payment_method, transaction_id, receipt_number) VALUES (?, ?, ?, ?, ?, ?)`,
            [bill_id, account_no, paymentAmount, payment_method, transId, receipt], (err) => {
            if (err) return res.status(500).json({ error: err.message });
            
            db.query(`UPDATE bills SET paid_amount = ?, remaining_amount = ?, payment_status = ? WHERE bill_id = ?`,
                [newPaidAmount, remainingAmount, paymentStatus, bill_id], (err) => {
                if (err) return res.status(500).json({ error: err.message });
                
                res.json({ 
                    success: true, 
                    receipt_number: receipt, 
                    remaining_balance: remainingAmount, 
                    is_fully_paid: paymentStatus === 'paid' 
                });
            });
        });
    });
});

app.post('/api/customer/report-leak', (req, res) => {
    const { account_no, location, description, severity } = req.body;
    const reportNo = 'LEAK' + Date.now();
    db.query("INSERT INTO leak_reports (report_number, account_no, location, description, severity) VALUES (?, ?, ?, ?, ?)",
        [reportNo, account_no, location, description, severity], (err) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ success: true });
    });
});

app.post('/api/customer/send-message', (req, res) => {
    const { account_no, customer_name, customer_email, subject, message } = req.body;
    db.query("INSERT INTO customer_messages (account_no, customer_name, customer_email, subject, message) VALUES (?, ?, ?, ?, ?)",
        [account_no, customer_name, customer_email, subject, message], (err) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ success: true });
    });
});

app.get('/api/customer/messages/:account_no', (req, res) => {
    db.query("SELECT * FROM customer_messages WHERE account_no = ? ORDER BY created_at DESC", [req.params.account_no], (err, messages) => {
        res.json(messages || []);
    });
});

// ============================================
// ADMIN ROUTES
// ============================================
app.get('/api/admin/users', verifyToken, isAdmin, (req, res) => {
    db.query("SELECT u.*, c.account_no, c.meter_number, c.phone FROM users u LEFT JOIN customers c ON u.user_id = c.user_id", (err, users) => {
        res.json(users);
    });
});

app.put('/api/admin/users/:id/role', verifyToken, isAdmin, (req, res) => {
    db.query("UPDATE users SET role = ? WHERE user_id = ?", [req.body.role, req.params.id], (err) => {
        res.json({ success: true });
    });
});

app.post('/api/admin/add-customer', verifyToken, isAdmin, (req, res) => {
    const { username, email, password, full_name, phone, address, district, meter_number } = req.body;
    const hashed = bcrypt.hashSync(password, 10);
    
    db.query("INSERT INTO users (username, email, password_hash, full_name, role, email_verified, is_active) VALUES (?, ?, ?, ?, 'customer', 1, 1)",
        [username, email, hashed, full_name], (err, result) => {
        if (err) return res.status(500).json({ error: err.message });
        
        const userId = result.insertId;
        const account_no = 'MAK' + new Date().getFullYear() + String(userId).padStart(6, '0');
        const meter = meter_number || 'MTR' + String(userId).padStart(6, '0');
        
        db.query("INSERT INTO customers (account_no, user_id, name, email, phone, address, district, meter_number) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            [account_no, userId, full_name, email, phone, address, district, meter], (err) => {
            res.json({ success: true, account_no });
        });
    });
});

app.put('/api/admin/edit-customer/:account_no', verifyToken, isAdmin, (req, res) => {
    const { name, email, phone, address, district, meter_number } = req.body;
    db.query("UPDATE customers SET name = ?, email = ?, phone = ?, address = ?, district = ?, meter_number = ? WHERE account_no = ?",
        [name, email, phone, address, district, meter_number, req.params.account_no], (err) => {
        res.json({ success: true });
    });
});

app.delete('/api/admin/delete-customer/:account_no', verifyToken, isAdmin, (req, res) => {
    db.query("SELECT user_id FROM customers WHERE account_no = ?", [req.params.account_no], (err, result) => {
        const userId = result[0]?.user_id;
        db.query("DELETE FROM payments WHERE account_no = ?", [req.params.account_no]);
        db.query("DELETE FROM bills WHERE account_no = ?", [req.params.account_no]);
        db.query("DELETE FROM leak_reports WHERE account_no = ?", [req.params.account_no]);
        db.query("DELETE FROM customers WHERE account_no = ?", [req.params.account_no], (err) => {
            if (userId) db.query("DELETE FROM users WHERE user_id = ?", [userId]);
            res.json({ success: true });
        });
    });
});

app.get('/api/admin/bills', verifyToken, isAdmin, (req, res) => {
    db.query("SELECT b.*, c.name FROM bills b JOIN customers c ON b.account_no = c.account_no ORDER BY b.generated_date DESC", (err, bills) => {
        res.json(bills);
    });
});

app.post('/api/admin/generate-bill', verifyToken, isAdmin, (req, res) => {
    const { account_no, month, year, units_consumed } = req.body;
    const waterCharge = units_consumed * 5;
    const fixedCharge = 25;
    const total = waterCharge + fixedCharge;
    const billNumber = 'BILL' + Date.now();
    const dueDate = new Date();
    dueDate.setDate(dueDate.getDate() + 30);
    
    db.query(`INSERT INTO bills (bill_number, account_no, month, year, units_consumed, water_charge, fixed_charge, total_amount, due_date, payment_status, paid_amount, remaining_amount) 
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?)`,
        [billNumber, account_no, month, year, units_consumed, waterCharge, fixedCharge, total, dueDate.toISOString().slice(0, 10), total], (err) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ success: true });
    });
});

app.get('/api/admin/payments', verifyToken, isAdmin, (req, res) => {
    db.query("SELECT p.*, c.name FROM payments p JOIN customers c ON p.account_no = c.account_no ORDER BY p.payment_date DESC", (err, payments) => {
        res.json(payments);
    });
});

app.post('/api/admin/process-payment', verifyToken, isAdmin, (req, res) => {
    const { bill_id, account_no, amount, payment_method } = req.body;
    const receipt = 'RCP' + Date.now() + Math.floor(Math.random() * 10000);
    const transId = 'OFF' + Date.now() + Math.floor(Math.random() * 10000);
    
    db.query("SELECT * FROM bills WHERE bill_id = ? AND account_no = ?", [bill_id, account_no], (err, bill) => {
        if (err || bill.length === 0) return res.status(404).json({ error: "Bill not found" });
        
        const newPaid = (bill[0].paid_amount || 0) + amount;
        const remaining = bill[0].total_amount - newPaid;
        const status = remaining <= 0 ? 'paid' : 'partial';
        
        db.query("INSERT INTO payments (bill_id, account_no, amount_paid, payment_method, transaction_id, receipt_number) VALUES (?, ?, ?, ?, ?, ?)",
            [bill_id, account_no, amount, payment_method, transId, receipt], (err) => {
            if (err) return res.status(500).json({ error: err.message });
            
            db.query("UPDATE bills SET paid_amount = ?, remaining_amount = ?, payment_status = ? WHERE bill_id = ?",
                [newPaid, remaining < 0 ? 0 : remaining, status, bill_id], (err) => {
                res.json({ success: true, receipt_number: receipt });
            });
        });
    });
});

app.get('/api/admin/billing-rates', verifyToken, isAdmin, (req, res) => {
    db.query("SELECT * FROM billing_rates", (err, rates) => {
        res.json(rates);
    });
});

app.post('/api/admin/billing-rates', verifyToken, isAdmin, (req, res) => {
    const { rate_tier, min_usage, max_usage, cost_per_unit, fixed_charge } = req.body;
    db.query("INSERT INTO billing_rates (rate_tier, min_usage, max_usage, cost_per_unit, fixed_charge) VALUES (?, ?, ?, ?, ?)",
        [rate_tier, min_usage, max_usage || 999999, cost_per_unit, fixed_charge || 25], (err) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ success: true });
    });
});

app.delete('/api/admin/billing-rates/:id', verifyToken, isAdmin, (req, res) => {
    db.query("DELETE FROM billing_rates WHERE rate_id = ?", [req.params.id], (err) => {
        res.json({ success: true });
    });
});

app.post('/api/admin/meter-reading', verifyToken, isAdmin, (req, res) => {
    const { account_no, reading_date, current_reading, month, year } = req.body;
    
    db.query("SELECT current_reading FROM water_usage WHERE account_no = ? ORDER BY reading_date DESC LIMIT 1", [account_no], (err, last) => {
        const prev = last[0]?.current_reading || 0;
        const units = current_reading - prev;
        
        db.query("INSERT INTO water_usage (account_no, reading_date, previous_reading, current_reading, units_consumed, month, year) VALUES (?, ?, ?, ?, ?, ?, ?)",
            [account_no, reading_date, prev, current_reading, units, month, year], (err) => {
            if (err) return res.status(500).json({ error: err.message });
            
            const waterCharge = units * 5;
            const fixedCharge = 25;
            const total = waterCharge + fixedCharge;
            const billNumber = 'BILL' + Date.now();
            const dueDate = new Date();
            dueDate.setDate(dueDate.getDate() + 30);
            
            db.query(`INSERT INTO bills (bill_number, account_no, month, year, units_consumed, water_charge, fixed_charge, total_amount, due_date, payment_status, paid_amount, remaining_amount) 
                      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?)`,
                [billNumber, account_no, month, year, units, waterCharge, fixedCharge, total, dueDate.toISOString().slice(0, 10), total], (err) => {
                if (err) return res.status(500).json({ error: err.message });
                res.json({ success: true });
            });
        });
    });
});

app.get('/api/admin/leaks', verifyToken, isAdmin, (req, res) => {
    db.query("SELECT l.*, c.name, c.phone FROM leak_reports l JOIN customers c ON l.account_no = c.account_no ORDER BY l.reported_date DESC", (err, leaks) => {
        res.json(leaks);
    });
});

app.put('/api/admin/leaks/:id/assign', verifyToken, isAdmin, (req, res) => {
    db.query("UPDATE leak_reports SET assigned_to = ?, status = 'assigned' WHERE leak_id = ?", [req.body.assigned_to, req.params.id], (err) => {
        res.json({ success: true });
    });
});

app.put('/api/admin/leaks/:id/status', verifyToken, isAdmin, (req, res) => {
    db.query("UPDATE leak_reports SET status = ? WHERE leak_id = ?", [req.body.status, req.params.id], (err) => {
        res.json({ success: true });
    });
});

app.post('/api/admin/send-message', verifyToken, isAdmin, (req, res) => {
    const { subject, message, recipient_type } = req.body;
    let query = "SELECT email FROM customers";
    if (recipient_type === 'paid') query = "SELECT DISTINCT c.email FROM customers c JOIN bills b ON c.account_no = b.account_no WHERE b.payment_status = 'paid'";
    if (recipient_type === 'unpaid') query = "SELECT DISTINCT c.email FROM customers c JOIN bills b ON c.account_no = b.account_no WHERE b.payment_status IN ('pending', 'partial')";
    
    db.query(query, (err, customers) => {
        res.json({ success: true, count: customers.length });
    });
});

app.get('/api/admin/messages', verifyToken, isAdmin, (req, res) => {
    db.query("SELECT * FROM customer_messages ORDER BY created_at DESC", (err, messages) => {
        res.json(messages);
    });
});

app.post('/api/admin/reply-message/:id', verifyToken, isAdmin, (req, res) => {
    const { reply } = req.body;
    db.query("UPDATE customer_messages SET admin_reply = ?, status = 'replied', replied_at = NOW() WHERE message_id = ?", [reply, req.params.id], (err) => {
        res.json({ success: true });
    });
});

app.get('/api/manager/stats', (req, res) => {
    db.query("SELECT COUNT(*) as total_customers FROM customers", (err, c) => {
        db.query("SELECT COALESCE(SUM(remaining_amount), 0) as total_unpaid FROM bills WHERE payment_status != 'paid'", (err, u) => {
            db.query("SELECT COALESCE(SUM(amount_paid), 0) as total_revenue FROM payments", (err, r) => {
                db.query("SELECT COUNT(*) as active_leaks FROM leak_reports WHERE status != 'fixed'", (err, l) => {
                    res.json({
                        total_customers: c[0].total_customers,
                        total_unpaid: u[0].total_unpaid || 0,
                        total_revenue: r[0].total_revenue || 0,
                        active_leaks: l[0].active_leaks || 0
                    });
                });
            });
        });
    });
});

app.get('/api/health', (req, res) => {
    res.json({ status: 'OK' });
});

app.listen(PORT, () => {
    console.log(`🚀 Server running on http://localhost:${PORT}`);
    console.log(`🔑 Admin: admin@makoae.co.ls / admin123`);
});