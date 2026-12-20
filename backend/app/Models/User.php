<?php

namespace App\Models;

// use Illuminate\Contracts\Auth\MustVerifyEmail;
use Database\Factories\UserFactory;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Foundation\Auth\User as Authenticatable;
use Illuminate\Notifications\Notifiable;
use Laravel\Sanctum\HasApiTokens;

class User extends Authenticatable
{
    /** @use HasFactory<UserFactory> */
    use HasApiTokens, HasFactory, Notifiable;

    /**
     * The attributes that are mass assignable.
     *
     * @var list<string>
     */
    protected $fillable = [
        'name',
        'username',
        'email',
        'password',
        'default_password_hint',
        'password_setup_pending',
        'role',
        'is_active',
        'is_default',
    ];

    /**
     * The attributes that should be hidden for serialization.
     *
     * @var list<string>
     */
    protected $hidden = [
        'password',
        'remember_token',
        'reset_token',
    ];

    /**
     * Get the attributes that should be cast.
     *
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return [
            'email_verified_at' => 'datetime',
            'reset_token_expires_at' => 'datetime',
            'locked_until' => 'datetime',
            'password' => 'hashed',
            'role' => 'string',
            'is_active' => 'boolean',
            'password_setup_pending' => 'boolean',
            'is_default' => 'boolean',
        ];
    }

    /**
     * Check if user is an admin.
     */
    public function isAdmin(): bool
    {
        return $this->role === 'admin';
    }

    /**
     * Check if user is a cashier (the BRD calls this role "Staff").
     */
    public function isCashier(): bool
    {
        return $this->role === 'cashier';
    }

    /**
     * BRD (Account Management): an account may be deactivated by an Admin but
     * never deleted, so historical sales stay linked to the employee.
     */
    public function isActive(): bool
    {
        return (bool) $this->is_active;
    }

    /**
     * Limit queries to accounts an Admin may act on.
     */
    public function scopeActive($query)
    {
        return $query->where('is_active', true);
    }
}
